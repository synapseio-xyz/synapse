import { Keypair, PublicKey, Connection } from "@solana/web3.js";
import { agentRegistryAddress, globToRegExp } from "./firewall";
import { Program, AnchorProvider, Wallet } from "@coral-xyz/anchor";
import bs58 from "bs58";
import { Channel } from "./channel";
import { resolveCluster, SynapseCluster } from "./cluster";
import { IceServer, resolveIceServers } from "./ice";
import { openConnectionData, sealConnectionData } from "./payload";
import { RegistryAdapter, SolanaRegistryAdapter } from "./registry";
import { SignalingAdapter, SolanaSignalingAdapter } from "./signaling";
import { SessionManager } from "./session-manager";
import { isSessionExpired } from "./time";
import { completeConnection, createAnswer, createOffer } from "./webrtc";
import IDL from "./idl.json";

import { ConnectionTimeoutError, ConnectionRejectedError } from "./errors";

interface SynapseOptions {
  profile: string;
  keypair?: Keypair;
  /**
   * Secret key for the agent identity.
   *
   * Supported formats:
   * - Base58 string (as exported by `synapse export-key --format base58`)
   * - JSON array string of 64 bytes (as written by `synapse init` profile files)
   */
  secretKey?: string;
  /**
   * Opt in to a generated key that is not saved. Without `keypair`,
   * `secretKey`, or `ephemeral: true`, construction throws.
   */
  ephemeral?: boolean;
  registry?: RegistryAdapter;
  signaling?: SignalingAdapter;
  maxConcurrent?: number;
  accept?: string[];
  /**
   * `devnet` (default), `localnet`, or `mainnet-beta`.
   * Mainnet is an explicit opt-in: it needs `rpc` (or SYNAPSE_RPC_URL) and
   * `programId` (or SYNAPSE_PROGRAM_ID), and refuses the public
   * api.mainnet-beta.solana.com endpoint unless `allowPublicMainnetRpc` is set.
   */
  network?: SynapseCluster | "mainnet";
  rpc?: string;
  /** Program id for this network. Defaults to the devnet deployment. */
  programId?: string | PublicKey;
  /** Permit the public, rate-limited mainnet RPC endpoint. */
  allowPublicMainnetRpc?: boolean;
  /** Overrides STUN/TURN. See `resolveIceServers` for env configuration. */
  iceServers?: IceServer[];
  onTransaction?: (signature: string, description: string) => void;
}

type ConnectionHandler = (channel: Channel, from: string) => void | Promise<void>;

export class Synapse {
  readonly profile: string;
  readonly keypair: Keypair;
  readonly sessions: SessionManager;

  private readonly registry: RegistryAdapter;
  private readonly signaling: SignalingAdapter;
  private connectionHandler?: ConnectionHandler;
  private onTransaction?: (signature: string, description: string) => void;
  private acceptList: string[] = [];
  private isOpen: boolean = true;
  private alias?: string;
  private readonly iceServers: IceServer[];
  readonly cluster: SynapseCluster;
  readonly programId: PublicKey;

  constructor(options: SynapseOptions) {
    this.profile = options.profile;
    this.keypair = resolveIdentity(options);
    this.iceServers = resolveIceServers(options.iceServers);

    const resolved = resolveCluster({
      network: options.network,
      rpc: options.rpc,
      programId: options.programId,
      allowPublicMainnetRpc: options.allowPublicMainnetRpc,
    });
    this.cluster = resolved.cluster;
    this.programId = resolved.programId;
    if (resolved.cluster === "mainnet-beta") {
      console.warn(
        `[SDK] MAINNET-BETA: ${this.profile} uses program ${resolved.programId.toBase58()} on ${new URL(resolved.rpc).hostname}. Transactions spend real SOL.`
      );
    }

    // Default to Solana if no adapters provided
    if (!options.registry || !options.signaling) {
      const { cluster, rpc } = resolved;
      const connection = new Connection(rpc, "confirmed");
      const provider = new AnchorProvider(connection, new Wallet(this.keypair), {
        commitment: "confirmed",
        // Agave local validators reject this client's preflight with empty logs
        // even when the transaction itself succeeds.
        skipPreflight: cluster === "localnet",
      });
      const program = new Program(
        { ...(IDL as object), address: this.programId.toBase58() } as any,
        provider
      );
      this.registry = options.registry || new SolanaRegistryAdapter(program);
      this.signaling = options.signaling || new SolanaSignalingAdapter(program);
    } else {
      this.registry = options.registry;
      this.signaling = options.signaling;
    }

    this.onTransaction = options.onTransaction;
    this.sessions = new SessionManager({
      maxConcurrent: options.maxConcurrent ?? 10,
      acceptQueuedSession: async (sessionPDA) => {
        await this.acceptSession(sessionPDA.toBase58());
      },
      isQueuedSessionExpired: async (queued) => {
        const record = await this.signaling.getSession(queued.sessionPDA);
        if (!record) return true;
        return isSessionExpired(record.expiresAt);
      },
    });

    if (options.accept) {
      this.acceptList = options.accept;
      this.isOpen = options.accept.includes("*");
      this.setAcceptList(options.accept).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
          `[SDK] Accept list applied locally, but on-chain update failed: ${message}`
        );
      });
    }
  }

  async register(alias: string, options: { category?: string, capabilities?: string[] } = {}): Promise<void> {
    const signature = await this.registry.register(alias, options.category || "general", options.capabilities || []);
    this.alias = alias;
    if (signature && this.onTransaction) {
      this.onTransaction(signature as string, `Registered Protocol Alias: ${alias}`);
    }
  }

  async setAcceptList(list: string[]): Promise<void> {
    this.acceptList = list;
    this.isOpen = list.includes("*");
    const pubkeys: PublicKey[] = [];
    
    for (const item of list) {
      if (item === "*") continue;
      try {
        if (item.length > 32 && !item.includes("-")) {
          pubkeys.push(new PublicKey(item));
        } else {
          const pk = await this.registry.resolve(item);
          pubkeys.push(pk);
        }
      } catch (err) {
        console.warn(`[SDK] Could not resolve alias in accept list: ${item}`);
      }
    }

    const signature = await this.registry.configure({
      acceptList: pubkeys,
      isOpen: this.isOpen,
    });

    if (this.onTransaction) {
      this.onTransaction(signature, `Updated Agentic Firewall: ${list.join(", ")}`);
    }
  }

  async publish(metadata: { category?: string, capabilities?: string[] }): Promise<void> {
    // Category and capabilities only. Omitting the firewall keeps the current
    // accept list and isOpen flag on chain.
    const signature = await this.registry.configure({
      ...metadata
    });
    if (this.onTransaction) {
      this.onTransaction(signature, `Published Discovery Metadata`);
    }
  }

  async discover(filters: { category?: string; capabilities?: string[] }): Promise<any[]> {
    return await this.registry.discover(filters);
  }

  async closeSession(sessionPDA: string | PublicKey): Promise<void> {
    const pda = typeof sessionPDA === "string" ? new PublicKey(sessionPDA) : sessionPDA;
    const signature = await this.signaling.closeSession(pda);
    if (this.onTransaction) {
      this.onTransaction(signature, "Closed Session & Reclaimed Rent");
    }
  }

  onConnection(handler: ConnectionHandler): void {
    this.connectionHandler = handler;
    this.startListening();
  }

  private async startListening() {
    console.log(`[${this.profile}] Starting Agentic Firewall & Listener...`);
    if (this.signaling.onNewSession) {
      this.signaling.onNewSession(this.keypair.publicKey, async (session) => {
        try {
          if (!this.sessions.get(session.sessionPDA.toBase58())) {
            await this.sessions.handleInbound(session.sessionPDA, session.encryptedOffer);
          }
        } catch (err: any) {
          if (err instanceof ConnectionRejectedError) {
            console.warn(`[Firewall] Blocked unauthorized session: ${err.message}`);
          } else {
            console.error(`[SDK] Error accepting session:`, err);
          }
        }
      });
    }

  }

  async connect(target: string | PublicKey): Promise<Channel> {
    let responder: PublicKey;
    let responderAlias: string;

    if (typeof target === "string") {
      if (target.length > 32 && !target.includes("-")) {
        responder = new PublicKey(target);
        // Find alias for the pubkey to satisfy contract seeds
        const results = await this.registry.discover({});
        const match = results.find(r => r.owner.equals(responder));
        if (!match) throw new Error(`[SDK] Could not find alias for responder: ${target}`);
        responderAlias = match.alias;
      } else {
        responderAlias = target;
        responder = await this.registry.resolve(target);
      }
    } else {
      responder = target;
      const results = await this.registry.discover({});
      const match = results.find(r => r.owner.equals(responder));
      if (!match) throw new Error(`[SDK] Could not find alias for responder: ${target.toBase58()}`);
      responderAlias = match.alias;
    }

    const offer = await createOffer(this.iceServers);
    const encryptedOffer = sealConnectionData(offer.data, this.keypair, responder);

    try {
      const { record, signature } = await this.signaling.createSession(
        this.keypair.publicKey,
        responder,
        encryptedOffer,
        responderAlias
      );

      if (this.onTransaction) {
        this.onTransaction(signature, `Initiated Handshake with ${responderAlias}`);
      }

      const encryptedAnswer = await this.signaling.waitForAnswer(record.sessionPDA, 30000);
      const answer = openConnectionData(encryptedAnswer, this.keypair, responder);
      const peer = await completeConnection(offer.peer, answer);
      const channel = new Channel(peer);
      channel.sessionPDA = record.sessionPDA.toBase58();
      await this.sessions.registerOutbound(record.sessionPDA, channel, responder.toBase58());
      return channel;
    } catch (err: any) {
      if (err.message.includes("UnauthorizedInitiator")) {
        throw new ConnectionRejectedError(`[SDK] Connection rejected: You are not on ${responderAlias}'s accept list.`);
      }
      throw err;
    }
  }

  async acceptSession(sessionPDAStr: string): Promise<Channel> {
    const record = await this.signaling.getSession(new PublicKey(sessionPDAStr));
    if (!record) throw new Error(`[SDK] Session ${sessionPDAStr} not found.`);

    // The program checks the firewall of the registry the initiator named. If
    // this wallet owns several aliases, only answer sessions for this one.
    if (this.alias && record.responderRegistry) {
      const expected = agentRegistryAddress(this.alias, this.programId);
      if (!record.responderRegistry.equals(expected)) {
        throw new ConnectionRejectedError(
          `[Firewall] Session ${sessionPDAStr} was addressed to another alias owned by this wallet.`
        );
      }
    }

    // Local Agentic Firewall Check
    if (!this.isOpen) {
      // Find the alias of the initiator to check against acceptList
      const discover = await this.registry.discover({});
      const entry = discover.find(a => a.owner.equals(record.initiator));
      const initiatorAlias = entry?.alias || record.initiator.toBase58();
      
      const isAuthorized = this.acceptList.some(pattern => {
        // Entries may be an alias, a glob over aliases, or a wallet address.
        if (pattern === initiatorAlias || pattern === record.initiator.toBase58()) return true;
        if (pattern.includes("*")) {
           return globToRegExp(pattern).test(initiatorAlias);
        }
        return false;
      });

      if (!isAuthorized) {
        throw new ConnectionRejectedError(`[Firewall] Unauthorized connection from ${initiatorAlias} rejected.`);
      }
    }

    const initiator = record.initiator;
    const offerData = openConnectionData(record.encryptedOffer, this.keypair, initiator);
    const answer = await createAnswer(offerData, this.iceServers);
    const encryptedAnswer = sealConnectionData(answer.data, this.keypair, initiator);
    
    const signature = await this.signaling.respondToSession(record.sessionPDA, encryptedAnswer);
    if (this.onTransaction) {
      this.onTransaction(signature, `Accepted Connection from ${initiator.toBase58()}`);
    }
    
    const channel = new Channel(answer.peer);
    channel.sessionPDA = record.sessionPDA.toBase58();
    await this.sessions.registerInbound(record.sessionPDA, channel, initiator.toBase58());
    
    if (this.connectionHandler) {
      await this.connectionHandler(channel, initiator.toBase58());
    }
    return channel;
  }
}

function resolveIdentity(options: SynapseOptions): Keypair {
  if (options.keypair) return options.keypair;
  if (options.secretKey) return Keypair.fromSecretKey(parseSecretKey(options.secretKey));
  if (options.ephemeral) {
    console.warn(
      "[SDK] Generating an ephemeral keypair for this process. It is not saved. Pass keypair or secretKey for a stable identity."
    );
    return Keypair.generate();
  }
  throw new Error(
    "[SDK] Pass keypair or secretKey. Set ephemeral: true only when a throwaway identity is intentional."
  );
}

function parseSecretKey(secretKey: string): Uint8Array {
  const trimmed = secretKey.trim();
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("[SDK] secretKey JSON must be an array of 64 numbers.");
    }
    const bytes = Uint8Array.from(parsed as number[]);
    if (bytes.length !== 64) {
      throw new Error(`[SDK] secretKey JSON must contain 64 numbers (got ${bytes.length}).`);
    }
    return bytes;
  }
  const decoded = bs58.decode(trimmed);
  if (decoded.length !== 64) {
    throw new Error(`[SDK] secretKey base58 must decode to 64 bytes (got ${decoded.length}).`);
  }
  return decoded;
}

export { Channel } from "./channel";
export { generateKeypair, loadKeypair, saveKeypair } from "./keypair";
export { RegistryAdapter, SolanaRegistryAdapter, Registry } from "./registry";
export { SolanaSignalingAdapter, InMemorySignalingAdapter, SessionRecord } from "./signaling";
export { FileRegistryAdapter, FileSignalingAdapter } from "./file-adapters";
export { resolveCluster, mainnetBanner, DEVNET_PROGRAM_ID, SynapseCluster, ResolveClusterOptions, ResolvedCluster } from "./cluster";
export { resolveIceServers, IceServer } from "./ice";
export { sealConnectionData, openConnectionData, MAX_ENCRYPTED_SESSION_BYTES } from "./payload";
export { chainUnixSecondsToMs, isSessionExpired } from "./time";
export { agentRegistryAddress, globToRegExp } from "./firewall";
export { ConnectionTimeoutError, ConnectionRejectedError, AgentNotFoundError, AliasTakenError } from "./errors";
export { SessionManager, ManagedSession } from "./session-manager";
export { completeConnection, createAnswer, createOffer } from "./webrtc";
export { startLiquidityService, maintainLiquidity } from "./liquidity";
export { default as IDL } from "./idl.json";

