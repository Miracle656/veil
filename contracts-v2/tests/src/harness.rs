extern crate std;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ml_dsa::{MlDsa65, SigningKey as MlDsaSigningKey};
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature as P256Signature, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contracttype,
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, IntoVal, Map, Symbol, Val, Vec,
};
use std::vec::Vec as StdVec;

pub mod account {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/veil_account_v2.wasm");
}
pub mod factory {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/veil_factory_v2.wasm");
}
pub mod webauthn_verifier {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/veil_webauthn_verifier.wasm"
    );
}
pub mod mldsa_verifier {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/veil_mldsa_verifier.wasm");
}

pub mod ed25519_verifier {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/veil_ed25519_verifier.wasm"
    );
}

pub mod spending_limit_policy {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/veil_spending_limit_policy.wasm"
    );
}

pub mod recipient_allowlist_policy {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/veil_recipient_allowlist_policy.wasm"
    );
}

pub use account::{AuthDigestPreimage, AuthPayload, Signer};

/// Must match `CONTEXT` in the ML-DSA verifier.
pub const MLDSA_CONTEXT: &[u8] = b"veil-smart-account/ml-dsa-65/v1";

/// Mirrors `stellar_accounts::verifiers::webauthn::WebAuthnSigData`.
#[contracttype]
#[derive(Clone)]
pub struct WebAuthnSigData {
    pub signature: BytesN<64>,
    pub authenticator_data: Bytes,
    pub client_data: Bytes,
}

/// Mirrors `MlDsa65SigData` in the ML-DSA verifier.
#[contracttype]
#[derive(Clone)]
pub struct MlDsa65SigData {
    pub public_key: BytesN<1952>,
    pub signature: BytesN<3309>,
}

/// The origin a browser on Veil's website puts in an assertion.
pub const WEB_ORIGIN: &str = "https://app.useveilapp.xyz";
/// The origin Veil's Android app puts in an assertion (its signing-key hash).
pub const ANDROID_ORIGIN: &str = "android:apk-key-hash:D9qli1VVzfL7b5X0pddQcUG1tB6298g7VBbxvJkJV0Q";

/// A stand-in for a user's passkey.
pub struct Passkey(SigningKey);

impl Passkey {
    pub fn new(seed: u8) -> Self {
        Self(SigningKey::from_slice(&[seed; 32]).unwrap())
    }

    pub fn public_key(&self) -> [u8; 65] {
        self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
    }

    /// A WebAuthn assertion over `digest`, encoded as the verifier expects,
    /// as the website produces it.
    pub fn sign(&self, e: &Env, digest: &BytesN<32>) -> Bytes {
        self.sign_as(e, digest, WEB_ORIGIN, "")
    }

    /// The same assertion as another platform writes it. `origin` is what the
    /// platform puts in clientDataJSON; `extra` is any further members it adds
    /// (Android adds `"androidPackageName"`), written as `,"name":"value"`.
    pub fn sign_as(&self, e: &Env, digest: &BytesN<32>, origin: &str, extra: &str) -> Bytes {
        let challenge = URL_SAFE_NO_PAD.encode(digest.to_array());
        let client_data = std::format!(
            r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{origin}","crossOrigin":false{extra}}}"#
        );
        let mut authenticator_data = StdVec::new();
        authenticator_data.extend_from_slice(&Sha256::digest(b"app.useveilapp.xyz"));
        authenticator_data.push(0x05); // user present + user verified
        authenticator_data.extend_from_slice(&[0, 0, 0, 0]);

        let mut signed = authenticator_data.clone();
        signed.extend_from_slice(&Sha256::digest(client_data.as_bytes()));
        let signature: P256Signature = self.0.sign_prehash(&Sha256::digest(&signed)).unwrap();
        let signature = signature.normalize_s().unwrap_or(signature);

        WebAuthnSigData {
            signature: BytesN::from_array(e, &signature.to_bytes().into()),
            authenticator_data: Bytes::from_slice(e, &authenticator_data),
            client_data: Bytes::from_slice(e, client_data.as_bytes()),
        }
        .to_xdr(e)
    }
}

/// A stand-in for a user's post-quantum key.
pub struct QuantumKey(MlDsaSigningKey<MlDsa65>);

impl QuantumKey {
    pub fn new(seed: u8) -> Self {
        Self(MlDsaSigningKey::<MlDsa65>::from_seed(&[seed; 32].into()))
    }

    pub fn public_key(&self) -> StdVec<u8> {
        self.0.expanded_key().verifying_key().encode().to_vec()
    }

    /// What the account stores for this signer: SHA-256 of the public key.
    pub fn key_hash(&self) -> [u8; 32] {
        Sha256::digest(self.public_key()).into()
    }

    pub fn sign_raw(&self, message: &[u8], context: &[u8]) -> StdVec<u8> {
        self.0.expanded_key().sign_deterministic(message, context).unwrap().encode().to_vec()
    }

    pub fn sig_data(&self, e: &Env, signature: &[u8]) -> Bytes {
        MlDsa65SigData {
            public_key: BytesN::from_array(e, &self.public_key().try_into().unwrap()),
            signature: BytesN::from_array(e, &signature.try_into().unwrap()),
        }
        .to_xdr(e)
    }

    pub fn sign(&self, e: &Env, digest: &BytesN<32>) -> Bytes {
        self.sig_data(e, &self.sign_raw(&digest.to_array(), MLDSA_CONTEXT))
    }
}

/// One deployed v2 wallet and everything around it.
pub struct World {
    pub e: Env,
    pub webauthn_verifier: Address,
    pub mldsa_verifier: Address,
    pub factory: Address,
    pub account: Address,
    pub passkey: Passkey,
    pub quantum: QuantumKey,
    pub token: Address,
}

impl World {
    pub fn new() -> Self {
        let e = Env::default();
        let webauthn_verifier = e.register(webauthn_verifier::WASM, ());
        let mldsa_verifier = e.register(mldsa_verifier::WASM, ());
        let account_hash = e.deployer().upload_contract_wasm(account::WASM);
        let factory = e.register(factory::WASM, (account_hash,));
        Self::assemble(
            e,
            webauthn_verifier,
            mldsa_verifier,
            factory,
            Passkey::new(7),
            QuantumKey::new(9),
        )
    }

    /// Deploys a wallet for the given keys through an already registered
    /// factory, and funds it with 1,000 units of a test token.
    pub fn assemble(
        e: Env,
        webauthn_verifier: Address,
        mldsa_verifier: Address,
        factory: Address,
        passkey: Passkey,
        quantum: QuantumKey,
    ) -> Self {
        let admin = Address::generate(&e);
        let token = e.register_stellar_asset_contract_v2(admin).address();
        let mut w = Self {
            account: factory.clone(),
            e,
            webauthn_verifier,
            mldsa_verifier,
            factory,
            passkey,
            quantum,
            token,
        };
        w.account = w.deploy(0);
        w.e.mock_all_auths();
        StellarAssetClient::new(&w.e, &w.token).mint(&w.account, &1_000);
        w.e.set_auths(&[]);
        w
    }

    pub fn factory_client(&self) -> factory::Client<'_> {
        factory::Client::new(&self.e, &self.factory)
    }

    /// The same signers, typed for the factory's client.
    pub fn factory_signers(&self) -> Vec<factory::Signer> {
        use soroban_sdk::FromVal;
        Vec::from_val(&self.e, &self.signers().to_val())
    }

    pub fn deploy(&self, salt: u32) -> Address {
        self.factory_client().deploy(&self.factory_signers(), &Map::new(&self.e), &salt)
    }

    pub fn account_client(&self) -> account::Client<'_> {
        account::Client::new(&self.e, &self.account)
    }

    pub fn token_client(&self) -> TokenClient<'_> {
        TokenClient::new(&self.e, &self.token)
    }

    pub fn passkey_signer(&self) -> Signer {
        Signer::External(
            self.webauthn_verifier.clone(),
            Bytes::from_slice(&self.e, &self.passkey.public_key()),
        )
    }

    pub fn quantum_signer(&self) -> Signer {
        Signer::External(
            self.mldsa_verifier.clone(),
            Bytes::from_slice(&self.e, &self.quantum.key_hash()),
        )
    }

    /// The hybrid pair: with no policy on the rule, the account requires
    /// every signer of the rule.
    pub fn signers(&self) -> Vec<Signer> {
        Vec::from_array(&self.e, [self.passkey_signer(), self.quantum_signer()])
    }

    /// The digest both keys sign for `signature_payload` under rule 0.
    pub fn digest(&self, signature_payload: &BytesN<32>) -> BytesN<32> {
        self.account_client().auth_digest(&AuthDigestPreimage {
            account: self.account.clone(),
            signature_payload: signature_payload.clone(),
            context_rule_ids: Vec::from_array(&self.e, [0u32]),
        })
    }

    pub fn payload(&self, signatures: &[(Signer, Bytes)]) -> Val {
        let mut signers = Map::new(&self.e);
        for (signer, sig) in signatures {
            signers.set(signer.clone(), sig.clone());
        }
        AuthPayload { signers, context_rule_ids: Vec::from_array(&self.e, [0u32]) }
            .into_val(&self.e)
    }

    pub fn transfer_context(&self) -> Vec<Context> {
        let to = Address::generate(&self.e);
        Vec::from_array(
            &self.e,
            [Context::Contract(ContractContext {
                contract: self.token.clone(),
                fn_name: Symbol::new(&self.e, "transfer"),
                args: (self.account.clone(), to, 10_i128).into_val(&self.e),
            })],
        )
    }

    /// Runs the account's `__check_auth` directly.
    pub fn check_auth(
        &self,
        signature_payload: &BytesN<32>,
        signatures: &[(Signer, Bytes)],
        contexts: &Vec<Context>,
    ) -> bool {
        self.e
            .try_invoke_contract_check_auth::<soroban_sdk::Error>(
                &self.account,
                signature_payload,
                self.payload(signatures),
                contexts,
            )
            .is_ok()
    }
}

// ---- Real authorization entries, as a client would submit them ----

use soroban_sdk::xdr::{
    self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits, ScVal,
    SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
    SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
};
use soroban_sdk::TryFromVal;

#[derive(Clone, Copy, PartialEq)]
pub enum Who {
    Both,
    PasskeyOnly,
    QuantumOnly,
}

impl World {
    /// An authorization entry for the account to call `contract.fn_name(args)`
    /// as the root invocation, signed by the chosen keys.
    pub fn entry(
        &self,
        contract: &Address,
        fn_name: &str,
        args: Vec<Val>,
        who: Who,
        nonce: i64,
    ) -> SorobanAuthorizationEntry {
        let e = &self.e;
        let sc_args: StdVec<ScVal> =
            args.iter().map(|v| ScVal::try_from_val(e, &v).unwrap()).collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: contract.try_into().unwrap(),
                function_name: fn_name.try_into().unwrap(),
                args: sc_args.try_into().unwrap(),
            }),
            sub_invocations: xdr::VecM::default(),
        };
        let expiration = e.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: xdr::Hash(e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration,
            invocation: invocation.clone(),
        });
        let hash: [u8; 32] = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap()).into();
        let digest = self.digest(&BytesN::from_array(e, &hash));

        let mut sigs = StdVec::new();
        if who != Who::QuantumOnly {
            sigs.push((self.passkey_signer(), self.passkey.sign(e, &digest)));
        }
        if who != Who::PasskeyOnly {
            sigs.push((self.quantum_signer(), self.quantum.sign(e, &digest)));
        }

        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.account).try_into().unwrap(),
                nonce,
                signature_expiration_ledger: expiration,
                signature: ScVal::try_from_val(e, &self.payload(&sigs)).unwrap(),
            }),
            root_invocation: invocation,
        }
    }
}
