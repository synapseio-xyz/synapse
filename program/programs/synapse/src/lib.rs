use anchor_lang::prelude::*;

declare_id!("eCv677gAYX6ptLtJrPv9Rj8C4eGA4c9ecswRT5QJbeG");

/// Alias, category, and each capability are bounded by the 32-byte PDA seed
/// limit and by what fits in one Solana transaction. The accept list is capped
/// for the same reason: a 100-pubkey list cannot be passed in a single
/// instruction, so configure replaces the whole list up to `MAX_ACCEPT_LIST`.
pub const MAX_ALIAS_LEN: usize = 32;
pub const MAX_CATEGORY_LEN: usize = 32;
pub const MAX_CAPABILITIES: usize = 8;
pub const MAX_CAPABILITY_LEN: usize = 32;
pub const MAX_ACCEPT_LIST: usize = 16;

#[program]
pub mod synapse {
    use super::*;

    pub fn register_agent(
        ctx: Context<RegisterAgent>,
        alias: String,
        category: String,
        capabilities: Vec<String>,
    ) -> Result<()> {
        validate_alias(&alias)?;
        validate_category(&category)?;
        validate_capabilities(&capabilities)?;

        let registry = &mut ctx.accounts.agent_registry;
        registry.alias = alias;
        registry.owner = ctx.accounts.owner.key();
        registry.category = category;
        registry.capabilities = capabilities;
        registry.accept_list = Vec::new();
        registry.is_open = true;
        registry.registered_at = Clock::get()?.unix_timestamp;
        registry.bump = ctx.bumps.agent_registry;

        Ok(())
    }

    pub fn configure_agent(
        ctx: Context<ConfigureAgent>,
        accept_list: Vec<Pubkey>,
        is_open: bool,
        category: Option<String>,
        capabilities: Option<Vec<String>>,
    ) -> Result<()> {
        require!(
            accept_list.len() <= MAX_ACCEPT_LIST,
            ErrorCode::AcceptListTooLong
        );
        if let Some(cat) = category.as_ref() {
            validate_category(cat)?;
        }
        if let Some(caps) = capabilities.as_ref() {
            validate_capabilities(caps)?;
        }

        let registry = &mut ctx.accounts.agent_registry;
        registry.accept_list = accept_list;
        registry.is_open = is_open;
        if let Some(cat) = category {
            registry.category = cat;
        }
        if let Some(caps) = capabilities {
            registry.capabilities = caps;
        }

        Ok(())
    }

    pub fn create_session(
        ctx: Context<CreateSession>,
        nonce: u64,
        ttl_seconds: u32,
        encrypted_offer: Vec<u8>,
        responder_alias: String,
    ) -> Result<()> {
        validate_ttl(ttl_seconds)?;
        validate_payload(&encrypted_offer)?;

        let responder_registry = &ctx.accounts.responder_registry;
        let initiator = ctx.accounts.initiator.key();

        if !responder_registry.is_open {
            let is_authorized = responder_registry
                .accept_list
                .iter()
                .any(|pk| pk == &initiator);
            require!(is_authorized, ErrorCode::UnauthorizedInitiator);
        }

        let now = Clock::get()?.unix_timestamp;
        let session = &mut ctx.accounts.session;
        session.initiator = initiator;
        session.responder = ctx.accounts.responder.key();
        // Bind the session to the alias whose firewall was checked, so a wallet
        // that owns several aliases can tell which policy admitted this session.
        session.responder_registry = responder_registry.key();
        session.encrypted_offer = encrypted_offer;
        session.encrypted_answer = None;
        session.status = SessionStatus::Pending;
        // `nonce` only distinguishes PDAs. Time comes from the cluster clock.
        session.created_at = now;
        session.expires_at = now
            .checked_add(ttl_seconds as i64)
            .ok_or(ErrorCode::InvalidSessionTtl)?;
        session.bump = ctx.bumps.session;
        // Nonce and alias are consumed as PDA seeds in the accounts struct.
        let _ = (nonce, responder_alias);

        Ok(())
    }

    pub fn respond_session(
        ctx: Context<RespondSession>,
        encrypted_answer: Vec<u8>,
    ) -> Result<()> {
        validate_payload(&encrypted_answer)?;

        let session = &mut ctx.accounts.session;
        require!(
            session.status == SessionStatus::Pending,
            ErrorCode::InvalidSessionStatus
        );
        require!(
            session.expires_at > Clock::get()?.unix_timestamp,
            ErrorCode::SessionExpired
        );

        session.encrypted_answer = Some(encrypted_answer);
        session.status = SessionStatus::Active;

        Ok(())
    }

    pub fn close_session(ctx: Context<CloseSession>) -> Result<()> {
        refund_answer_rent(
            &ctx.accounts.session,
            &ctx.accounts.responder.to_account_info(),
        )
    }

    pub fn expire_session(ctx: Context<ExpireSession>) -> Result<()> {
        let session = &ctx.accounts.session;
        require!(
            session.expires_at <= Clock::get()?.unix_timestamp,
            ErrorCode::SessionNotExpired
        );

        refund_answer_rent(session, &ctx.accounts.responder.to_account_info())
    }
}

fn validate_alias(alias: &str) -> Result<()> {
    require!(!alias.is_empty(), ErrorCode::AliasEmpty);
    require!(alias.len() <= MAX_ALIAS_LEN, ErrorCode::AliasTooLong);
    Ok(())
}

fn validate_category(category: &str) -> Result<()> {
    require!(
        category.len() <= MAX_CATEGORY_LEN,
        ErrorCode::CategoryTooLong
    );
    Ok(())
}

fn validate_capabilities(capabilities: &[String]) -> Result<()> {
    require!(
        capabilities.len() <= MAX_CAPABILITIES,
        ErrorCode::TooManyCapabilities
    );
    for capability in capabilities {
        require!(
            capability.len() <= MAX_CAPABILITY_LEN,
            ErrorCode::CapabilityTooLong
        );
    }
    Ok(())
}

fn validate_ttl(ttl_seconds: u32) -> Result<()> {
    require!(
        (1..=Session::MAX_TTL_SECONDS).contains(&ttl_seconds),
        ErrorCode::InvalidSessionTtl
    );
    Ok(())
}

fn validate_payload(payload: &[u8]) -> Result<()> {
    require!(!payload.is_empty(), ErrorCode::PayloadEmpty);
    require!(
        payload.len() <= Session::MAX_PAYLOAD_LEN,
        ErrorCode::PayloadTooLarge
    );
    Ok(())
}

/// The responder pays the rent for the bytes `respond_session` adds. Return
/// that share to the responder before Anchor's `close` sends the rest of the
/// account's lamports to the initiator.
fn refund_answer_rent<'info>(
    session: &Account<'info, Session>,
    responder: &AccountInfo<'info>,
) -> Result<()> {
    let Some(answer) = session.encrypted_answer.as_ref() else {
        return Ok(());
    };
    let offer_len = session.encrypted_offer.len();
    let session_info = session.to_account_info();
    // Only sessions answered through this program's realloc have exactly this
    // size. Pre-0.2.0 sessions are fixed 4008-byte slabs whose rent the
    // initiator paid in full, so all of it goes back to the initiator.
    if session_info.data_len() != 8 + Session::space(offer_len, Some(answer.len())) {
        return Ok(());
    }
    let rent = Rent::get()?;
    let with_answer = rent.minimum_balance(8 + Session::space(offer_len, Some(answer.len())));
    let without_answer = rent.minimum_balance(8 + Session::space(offer_len, None));
    let refund = with_answer
        .saturating_sub(without_answer)
        .min(session_info.lamports());
    if refund == 0 {
        return Ok(());
    }
    let session_lamports = session_info
        .lamports()
        .checked_sub(refund)
        .ok_or(ErrorCode::LamportMath)?;
    let responder_lamports = responder
        .lamports()
        .checked_add(refund)
        .ok_or(ErrorCode::LamportMath)?;
    // A responder wallet that was emptied after answering no longer exists.
    // Crediting it less than the rent-exempt minimum would make the runtime
    // reject the transaction, letting the responder block close and expire.
    // In that case the initiator keeps the whole balance.
    if responder_lamports < rent.minimum_balance(responder.data_len()) {
        return Ok(());
    }
    **session_info.try_borrow_mut_lamports()? = session_lamports;
    **responder.try_borrow_mut_lamports()? = responder_lamports;
    Ok(())
}

#[derive(Accounts)]
#[instruction(alias: String, category: String, capabilities: Vec<String>)]
pub struct RegisterAgent<'info> {
    #[account(
        init,
        payer = owner,
        space = 8 + AgentRegistry::size_for_register(&alias, &category, &capabilities),
        seeds = [b"agent", alias.as_bytes()],
        bump,
        constraint = !alias.is_empty() @ ErrorCode::AliasEmpty,
        constraint = alias.len() <= MAX_ALIAS_LEN @ ErrorCode::AliasTooLong,
        constraint = category.len() <= MAX_CATEGORY_LEN @ ErrorCode::CategoryTooLong,
    )]
    pub agent_registry: Account<'info, AgentRegistry>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(
    accept_list: Vec<Pubkey>,
    is_open: bool,
    category: Option<String>,
    capabilities: Option<Vec<String>>
)]
pub struct ConfigureAgent<'info> {
    #[account(
        mut,
        has_one = owner,
        realloc = 8 + AgentRegistry::size_after_configure(
            &agent_registry,
            &accept_list,
            &category,
            &capabilities,
        ),
        realloc::payer = owner,
        realloc::zero = true,
    )]
    pub agent_registry: Account<'info, AgentRegistry>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64, ttl_seconds: u32, encrypted_offer: Vec<u8>, responder_alias: String)]
pub struct CreateSession<'info> {
    #[account(
        init,
        payer = initiator,
        space = 8 + Session::space(encrypted_offer.len(), None),
        seeds = [
            b"session",
            initiator.key().as_ref(),
            responder.key().as_ref(),
            &nonce.to_le_bytes()
        ],
        bump,
        constraint = encrypted_offer.len() <= Session::MAX_PAYLOAD_LEN @ ErrorCode::PayloadTooLarge,
    )]
    pub session: Account<'info, Session>,
    #[account(mut)]
    pub initiator: Signer<'info>,
    /// CHECK: Must equal `responder_registry.owner`. Not a signer on create;
    /// that wallet signs `respond_session`.
    #[account(address = responder_registry.owner @ ErrorCode::ResponderMismatch)]
    pub responder: UncheckedAccount<'info>,
    #[account(
        seeds = [b"agent", responder_alias.as_bytes()],
        bump = responder_registry.bump,
    )]
    pub responder_registry: Account<'info, AgentRegistry>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(encrypted_answer: Vec<u8>)]
pub struct RespondSession<'info> {
    #[account(
        mut,
        has_one = responder,
        realloc = 8 + Session::space(session.encrypted_offer.len(), Some(encrypted_answer.len())),
        realloc::payer = responder,
        realloc::zero = true,
        constraint = encrypted_answer.len() <= Session::MAX_PAYLOAD_LEN @ ErrorCode::PayloadTooLarge,
    )]
    pub session: Account<'info, Session>,
    #[account(mut)]
    pub responder: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseSession<'info> {
    #[account(
        mut,
        has_one = initiator,
        has_one = responder,
        close = initiator
    )]
    pub session: Account<'info, Session>,
    #[account(mut)]
    pub initiator: Signer<'info>,
    /// CHECK: Receives the rent it paid for the answer. Must equal
    /// `session.responder`; not a signer.
    #[account(mut)]
    pub responder: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ExpireSession<'info> {
    #[account(
        mut,
        close = initiator
    )]
    pub session: Account<'info, Session>,
    /// CHECK: Rent goes back to the initiator recorded on the session.
    #[account(mut, address = session.initiator)]
    pub initiator: UncheckedAccount<'info>,
    /// CHECK: Receives the rent it paid for the answer. Must equal
    /// `session.responder`.
    #[account(mut, address = session.responder)]
    pub responder: UncheckedAccount<'info>,
}

#[account]
pub struct AgentRegistry {
    pub owner: Pubkey,
    pub alias: String,
    pub category: String,
    pub capabilities: Vec<String>,
    pub accept_list: Vec<Pubkey>,
    pub is_open: bool,
    pub registered_at: i64,
    pub bump: u8,
}

impl AgentRegistry {
    /// Borsh size at the documented maxima. The old constant treated each
    /// capability as 32 bytes and dropped the 4-byte string length prefix.
    pub const MAX_SIZE: usize = 32
        + 4
        + MAX_ALIAS_LEN
        + 4
        + MAX_CATEGORY_LEN
        + 4
        + MAX_CAPABILITIES * (4 + MAX_CAPABILITY_LEN)
        + 4
        + MAX_ACCEPT_LIST * 32
        + 1
        + 8
        + 1;

    pub fn size(
        alias_len: usize,
        category_len: usize,
        capability_lens: &[usize],
        accept_len: usize,
    ) -> usize {
        let capabilities: usize = capability_lens.iter().map(|len| 4 + *len).sum();
        32 + 4
            + alias_len
            + 4
            + category_len
            + 4
            + capabilities
            + 4
            + accept_len * 32
            + 1
            + 8
            + 1
    }

    pub fn size_for_register(alias: &str, category: &str, capabilities: &[String]) -> usize {
        let lens: Vec<usize> = capabilities.iter().map(|capability| capability.len()).collect();
        Self::size(alias.len(), category.len(), &lens, 0)
    }

    pub fn size_after_configure(
        current: &AgentRegistry,
        accept_list: &[Pubkey],
        category: &Option<String>,
        capabilities: &Option<Vec<String>>,
    ) -> usize {
        let category_len = category
            .as_ref()
            .map(|value| value.len())
            .unwrap_or(current.category.len());
        let capability_lens: Vec<usize> = match capabilities {
            Some(next) => next.iter().map(|capability| capability.len()).collect(),
            None => current
                .capabilities
                .iter()
                .map(|capability| capability.len())
                .collect(),
        };
        Self::size(
            current.alias.len(),
            category_len,
            &capability_lens,
            accept_list.len(),
        )
    }
}

#[account]
pub struct Session {
    pub initiator: Pubkey,
    pub responder: Pubkey,
    pub encrypted_offer: Vec<u8>,
    pub encrypted_answer: Option<Vec<u8>>,
    pub status: SessionStatus,
    pub created_at: i64,
    pub expires_at: i64,
    pub bump: u8,
    /// Agent registry whose firewall admitted this session. Appended last so
    /// the `initiator` and `responder` memcmp offsets (8 and 40) do not move.
    pub responder_registry: Pubkey,
}

impl Session {
    /// Ciphertext cap that still fits in one transaction next to the other
    /// create_session arguments. The account is sized to the bytes actually
    /// stored, not a fixed 4000-byte slab.
    pub const MAX_PAYLOAD_LEN: usize = 800;
    pub const MAX_TTL_SECONDS: u32 = 300;

    pub fn space(offer_len: usize, answer_len: Option<usize>) -> usize {
        let answer = match answer_len {
            None => 1,
            Some(len) => 1 + 4 + len,
        };
        32 + 32 + 4 + offer_len + answer + 1 + 8 + 8 + 1 + 32
    }

    pub const MAX_SIZE: usize =
        32 + 32 + 4 + Self::MAX_PAYLOAD_LEN + 1 + 4 + Self::MAX_PAYLOAD_LEN + 1 + 8 + 8 + 1 + 32;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq)]
pub enum SessionStatus {
    Pending,
    Active,
    Closed,
}

#[error_code]
pub enum ErrorCode {
    #[msg("Alias is too long. Maximum 32 bytes.")]
    AliasTooLong,
    #[msg("Category is too long. Maximum 32 bytes.")]
    CategoryTooLong,
    #[msg("Session is not in pending status.")]
    InvalidSessionStatus,
    #[msg("Session has expired.")]
    SessionExpired,
    #[msg("Session has not expired yet.")]
    SessionNotExpired,
    #[msg("Initiator is not authorized to connect to this agent.")]
    UnauthorizedInitiator,
    #[msg("Responder account does not own the responder agent registry.")]
    ResponderMismatch,
    #[msg("Session TTL must be between 1 and 300 seconds.")]
    InvalidSessionTtl,
    #[msg("Encrypted payload is too large to store in one session account.")]
    PayloadTooLarge,
    #[msg("Too many capabilities.")]
    TooManyCapabilities,
    #[msg("A capability string is too long. Maximum 32 bytes.")]
    CapabilityTooLong,
    #[msg("Accept list is too long to fit in one transaction.")]
    AcceptListTooLong,
    // New codes go at the end so existing error numbers stay stable.
    #[msg("Alias must not be empty.")]
    AliasEmpty,
    #[msg("Encrypted payload must not be empty.")]
    PayloadEmpty,
    #[msg("Lamport arithmetic overflowed.")]
    LamportMath,
}

#[cfg(test)]
mod size_tests {
    use super::*;

    fn pubkey(byte: u8) -> Pubkey {
        Pubkey::from([byte; 32])
    }

    #[test]
    fn registry_max_size_matches_borsh() {
        let registry = AgentRegistry {
            owner: pubkey(1),
            alias: "a".repeat(MAX_ALIAS_LEN),
            category: "c".repeat(MAX_CATEGORY_LEN),
            capabilities: vec!["x".repeat(MAX_CAPABILITY_LEN); MAX_CAPABILITIES],
            accept_list: vec![pubkey(2); MAX_ACCEPT_LIST],
            is_open: false,
            registered_at: 42,
            bump: 7,
        };
        let bytes = registry.try_to_vec().unwrap();
        assert_eq!(bytes.len(), AgentRegistry::MAX_SIZE);
        assert_eq!(
            AgentRegistry::size(
                MAX_ALIAS_LEN,
                MAX_CATEGORY_LEN,
                &[MAX_CAPABILITY_LEN; MAX_CAPABILITIES],
                MAX_ACCEPT_LIST
            ),
            bytes.len()
        );
    }

    #[test]
    fn session_size_matches_borsh() {
        let offer = vec![1u8; 3];
        let pending = Session {
            initiator: pubkey(1),
            responder: pubkey(2),
            encrypted_offer: offer.clone(),
            encrypted_answer: None,
            status: SessionStatus::Pending,
            created_at: 10,
            expires_at: 20,
            bump: 1,
            responder_registry: pubkey(3),
        };
        assert_eq!(
            pending.try_to_vec().unwrap().len(),
            Session::space(offer.len(), None)
        );

        let answer = vec![9u8; Session::MAX_PAYLOAD_LEN];
        let active = Session {
            initiator: pubkey(1),
            responder: pubkey(2),
            encrypted_offer: vec![7u8; Session::MAX_PAYLOAD_LEN],
            encrypted_answer: Some(answer.clone()),
            status: SessionStatus::Active,
            created_at: 10,
            expires_at: 20,
            bump: 1,
            responder_registry: pubkey(3),
        };
        assert_eq!(
            active.try_to_vec().unwrap().len(),
            Session::space(Session::MAX_PAYLOAD_LEN, Some(answer.len()))
        );
        assert_eq!(
            Session::space(Session::MAX_PAYLOAD_LEN, Some(Session::MAX_PAYLOAD_LEN)),
            Session::MAX_SIZE
        );
    }
}
