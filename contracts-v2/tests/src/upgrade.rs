//! Upgrades: only the wallet's own two keys can replace its code.
extern crate std;

use soroban_sdk::{testutils::Address as _, Address, IntoVal, Val, Vec};

use crate::harness::{account, webauthn_verifier, Who, World};

fn upgrade_args(w: &World, hash: &soroban_sdk::BytesN<32>, operator: &Address) -> Vec<Val> {
    (hash.clone(), operator.clone()).into_val(&w.e)
}

#[test]
fn nobody_else_can_upgrade_a_wallet() {
    let w = World::new();
    let new_hash = w.e.deployer().upload_contract_wasm(webauthn_verifier::WASM);
    let operator = Address::generate(&w.e);

    // No authorization at all.
    assert!(w.account_client().try_upgrade(&new_hash, &operator).is_err());

    // The "operator" authorizes: it is ignored, the wallet's keys are what count.
    w.e.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &operator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &w.account,
            fn_name: "upgrade",
            args: upgrade_args(&w, &new_hash, &operator),
            sub_invokes: &[],
        },
    }]);
    assert!(w.account_client().try_upgrade(&new_hash, &operator).is_err());

    // One of the two keys is not enough.
    for who in [Who::PasskeyOnly, Who::QuantumOnly] {
        let args = upgrade_args(&w, &new_hash, &operator);
        w.e.set_auths(&[w.entry(&w.account, "upgrade", args, who, 1)]);
        assert!(w.account_client().try_upgrade(&new_hash, &operator).is_err());
    }
}

#[test]
fn the_wallets_own_keys_can_upgrade_it_and_keep_its_state() {
    let w = World::new();
    // "New" code: the same account Wasm uploaded again stands in for a later
    // release. What matters is that the call is authorized and state survives.
    let new_hash = w.e.deployer().upload_contract_wasm(account::WASM);
    let operator = Address::generate(&w.e);
    let before = w.account_client().get_context_rule(&0);

    let args = upgrade_args(&w, &new_hash, &operator);
    w.e.set_auths(&[w.entry(&w.account, "upgrade", args, Who::Both, 1)]);
    w.account_client().upgrade(&new_hash, &operator);

    assert_eq!(w.account_client().get_context_rule(&0), before);
    assert_eq!(w.token_client().balance(&w.account), 1_000);

    // And the wallet still spends with both keys afterwards.
    let to = Address::generate(&w.e);
    let args: Vec<Val> = (w.account.clone(), to.clone(), 10_i128).into_val(&w.e);
    w.e.set_auths(&[w.entry(&w.token, "transfer", args, Who::Both, 2)]);
    w.token_client().transfer(&w.account, &to, &10);
    assert_eq!(w.token_client().balance(&to), 10);
}

#[test]
fn changing_signers_needs_both_keys() {
    let w = World::new();
    let extra = crate::harness::Signer::Delegated(Address::generate(&w.e));
    let args: Vec<Val> = (0u32, extra.clone()).into_val(&w.e);

    for who in [Who::PasskeyOnly, Who::QuantumOnly] {
        w.e.set_auths(&[w.entry(&w.account, "add_signer", args.clone(), who, 1)]);
        assert!(w.account_client().try_add_signer(&0, &extra).is_err());
    }
    w.e.set_auths(&[]);
    assert!(w.account_client().try_add_signer(&0, &extra).is_err());
    assert_eq!(w.account_client().get_context_rule(&0).signers.len(), 2);
}
