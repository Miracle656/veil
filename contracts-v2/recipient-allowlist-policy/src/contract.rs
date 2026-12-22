// Veil contracts v2: the recipient allowlist policy
//
// Veil's own code, written in December 2026. Nobody has audited it. It
// implements the `Policy` trait of OpenZeppelin stellar-contracts v0.8.0 (the
// audited release) and follows the shape of that library's spending-limit
// policy: storage per account and per rule, installed only on a rule for one
// contract, and changed only with the wallet's own authorization.
//
// Veil puts it next to the spending-limit policy on an allowance rule. The
// limited key (the assistant's, say) may then send that rule's token only to
// recipients the owner approved, and only within the limit. See
// docs/adr/0009-recipient-allowlist.md.

//! # Recipient Allowlist Policy Contract
//!
//! A policy that lets a `transfer` through only when it pays an address on
//! the list the smart account installed for that context rule. Deploy it once
//! and share it: every account keeps its own list for each of its rules.
//!
//! A muxed recipient counts as its base address, so listing an exchange covers
//! every deposit ID under it.

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, Address, Env, MuxedAddress, TryFromVal, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

/// The most recipients one rule may list.
///
/// Every payment scans the list, so it stays short: twenty covers a
/// household's regular merchants or an assistant's API providers, and keeps
/// the ledger entry small.
pub const MAX_RECIPIENTS: u32 = 20;

const DAY_IN_LEDGERS: u32 = 17_280;
const EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Installation parameters: the recipients the rule's signers may pay.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct RecipientAllowlistParams {
    pub recipients: Vec<Address>,
}

#[contracttype]
pub enum StorageKey {
    /// The recipients for one smart account's context rule.
    AccountContext(Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(u32)]
pub enum RecipientAllowlistError {
    /// No list is installed for this account and rule.
    NotInstalled = 4200,
    /// A list is already installed for this account and rule.
    AlreadyInstalled = 4201,
    /// The rule is not for one contract. Only `CallContract` rules are allowed.
    OnlyCallContractAllowed = 4202,
    /// The transfer pays an address that is not on the list.
    RecipientNotAllowed = 4203,
    /// No signer was authenticated, or the call is not a token `transfer`.
    NotAllowed = 4204,
    /// The list is empty, longer than `MAX_RECIPIENTS`, or repeats an address.
    InvalidRecipients = 4205,
    /// The recipient is already on the list.
    AlreadyListed = 4206,
    /// The recipient is not on the list.
    NotListed = 4207,
}

/// Emitted when an account installs a list on one of its rules.
#[contractevent]
#[derive(Clone, Debug)]
pub struct RecipientAllowlistInstalled {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub recipients: Vec<Address>,
}

/// Emitted when an account adds a recipient to a rule's list.
#[contractevent]
#[derive(Clone, Debug)]
pub struct RecipientAdded {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub recipient: Address,
}

/// Emitted when an account removes a recipient from a rule's list.
#[contractevent]
#[derive(Clone, Debug)]
pub struct RecipientRemoved {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub recipient: Address,
}

/// Emitted when the list is removed with its rule.
#[contractevent]
#[derive(Clone, Debug)]
pub struct RecipientAllowlistUninstalled {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
}

fn key(smart_account: &Address, context_rule_id: u32) -> StorageKey {
    StorageKey::AccountContext(smart_account.clone(), context_rule_id)
}

fn read(e: &Env, smart_account: &Address, context_rule_id: u32) -> Vec<Address> {
    let key = key(smart_account, context_rule_id);
    let recipients: Vec<Address> = e
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(e, RecipientAllowlistError::NotInstalled));
    e.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, EXTEND_AMOUNT);
    recipients
}

fn write(e: &Env, smart_account: &Address, context_rule_id: u32, recipients: &Vec<Address>) {
    let key = key(smart_account, context_rule_id);
    e.storage().persistent().set(&key, recipients);
    e.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, EXTEND_AMOUNT);
}

/// Refuses an empty list, one longer than `MAX_RECIPIENTS`, or one that
/// repeats an address.
fn check_list(e: &Env, recipients: &Vec<Address>) {
    let n = recipients.len();
    if n == 0 || n > MAX_RECIPIENTS {
        panic_with_error!(e, RecipientAllowlistError::InvalidRecipients)
    }
    for i in 0..n {
        let a = recipients.get_unchecked(i);
        for j in (i + 1)..n {
            if recipients.get_unchecked(j) == a {
                panic_with_error!(e, RecipientAllowlistError::InvalidRecipients)
            }
        }
    }
}

/// The base address that a `transfer(from, to, amount)` pays. Anything else
/// is refused.
fn recipient_of(e: &Env, context: &Context) -> Address {
    if let Context::Contract(ContractContext { fn_name, args, .. }) = context {
        if *fn_name == symbol_short!("transfer") && args.len() == 3 {
            if let Some(to) = args.get(1) {
                if let Ok(to) = MuxedAddress::try_from_val(e, &to) {
                    return to.address();
                }
            }
        }
    }
    panic_with_error!(e, RecipientAllowlistError::NotAllowed)
}

#[contract]
pub struct RecipientAllowlistPolicyContract;

#[contractimpl]
impl Policy for RecipientAllowlistPolicyContract {
    type AccountParams = RecipientAllowlistParams;

    /// Lets a `transfer` through only when it pays a listed recipient.
    ///
    /// Emits no event on purpose: an x402 facilitator refuses a payment
    /// whose simulation shows contract events other than the token transfer.
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if authenticated_signers.is_empty() {
            panic_with_error!(e, RecipientAllowlistError::NotAllowed)
        }
        let to = recipient_of(e, &context);
        if !read(e, &smart_account, context_rule.id).contains(&to) {
            panic_with_error!(e, RecipientAllowlistError::RecipientNotAllowed)
        }
    }

    /// Installs the list for one rule. Only a `CallContract` rule is allowed,
    /// which pins the rule to one token.
    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, RecipientAllowlistError::OnlyCallContractAllowed)
        }
        check_list(e, &install_params.recipients);
        if e.storage()
            .persistent()
            .has(&key(&smart_account, context_rule.id))
        {
            panic_with_error!(e, RecipientAllowlistError::AlreadyInstalled)
        }
        write(
            e,
            &smart_account,
            context_rule.id,
            &install_params.recipients,
        );
        RecipientAllowlistInstalled {
            smart_account,
            context_rule_id: context_rule.id,
            recipients: install_params.recipients,
        }
        .publish(e);
    }

    /// Removes the list. The account calls this when the rule is removed.
    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = key(&smart_account, context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, RecipientAllowlistError::NotInstalled)
        }
        e.storage().persistent().remove(&key);
        RecipientAllowlistUninstalled {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl RecipientAllowlistPolicyContract {
    /// The recipients a rule's signers may pay.
    pub fn get_recipients(e: Env, context_rule_id: u32, smart_account: Address) -> Vec<Address> {
        read(&e, &smart_account, context_rule_id)
    }

    /// Adds a recipient to a rule's list.
    ///
    /// Needs the smart account's own authorization. On a Veil wallet that
    /// means the owner's rule with both keys: an allowance rule is pinned to
    /// its token, so the limited key cannot authorize a call to this
    /// contract.
    pub fn add_recipient(e: Env, recipient: Address, context_rule_id: u32, smart_account: Address) {
        smart_account.require_auth();
        let mut recipients = read(&e, &smart_account, context_rule_id);
        if recipients.contains(&recipient) {
            panic_with_error!(&e, RecipientAllowlistError::AlreadyListed)
        }
        if recipients.len() >= MAX_RECIPIENTS {
            panic_with_error!(&e, RecipientAllowlistError::InvalidRecipients)
        }
        recipients.push_back(recipient.clone());
        write(&e, &smart_account, context_rule_id, &recipients);
        RecipientAdded {
            smart_account,
            context_rule_id,
            recipient,
        }
        .publish(&e);
    }

    /// Removes a recipient from a rule's list. Removing the last one leaves an
    /// empty list, which lets no payment through: a pause.
    pub fn remove_recipient(
        e: Env,
        recipient: Address,
        context_rule_id: u32,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        let mut recipients = read(&e, &smart_account, context_rule_id);
        let i = recipients
            .first_index_of(&recipient)
            .unwrap_or_else(|| panic_with_error!(&e, RecipientAllowlistError::NotListed));
        recipients.remove(i);
        write(&e, &smart_account, context_rule_id, &recipients);
        RecipientRemoved {
            smart_account,
            context_rule_id,
            recipient,
        }
        .publish(&e);
    }
}
