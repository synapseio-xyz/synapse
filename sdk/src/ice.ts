export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN = "stun:stun.l.google.com:19302";

/**
 * ICE servers for the peer connection.
 *
 * Precedence: explicit argument, then `SYNAPSE_ICE_SERVERS` (JSON array),
 * then `SYNAPSE_STUN_URLS` plus an optional `SYNAPSE_TURN_URL`.
 * The default is Google's public STUN server. There is no TURN server unless
 * one is configured.
 */
export function resolveIceServers(explicit?: IceServer[]): IceServer[] {
  if (explicit && explicit.length > 0) return explicit;

  const json = process.env.SYNAPSE_ICE_SERVERS;
  if (json && json.trim()) {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("[SDK] SYNAPSE_ICE_SERVERS must be a non-empty JSON array.");
    }
    return parsed as IceServer[];
  }

  const stun = process.env.SYNAPSE_STUN_URLS || DEFAULT_STUN;
  const servers: IceServer[] = [
    { urls: stun.split(",").map((url) => url.trim()).filter(Boolean) },
  ];

  const turn = process.env.SYNAPSE_TURN_URL;
  if (turn && turn.trim()) {
    const username = process.env.SYNAPSE_TURN_USERNAME;
    const credential = process.env.SYNAPSE_TURN_CREDENTIAL;
    if (!username || !credential) {
      throw new Error(
        "[SDK] SYNAPSE_TURN_URL is set. Also set SYNAPSE_TURN_USERNAME and SYNAPSE_TURN_CREDENTIAL."
      );
    }
    servers.push({
      urls: turn.split(",").map((url) => url.trim()).filter(Boolean),
      username,
      credential,
    });
  }

  return servers;
}
