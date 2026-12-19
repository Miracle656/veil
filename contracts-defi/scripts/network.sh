# Network settings for the stellar CLI, sourced by deploy.sh, verify.sh and
# registry.sh with the network as its argument: testnet or mainnet.
#
# Every CLI call names its RPC and passphrase (NET_ARGS). The CLI would
# otherwise let STELLAR_RPC_URL and STELLAR_NETWORK_PASSPHRASE, from the shell
# or from a .env file, override --network, and send a testnet call to mainnet.
#
# It sets:
#   NET_ARGS    the CLI's network flags
#   RPC_URL     the RPC they name
#   XLM         the network's XLM asset contract
#   REGISTRY    the Stellar Registry's self-service `unverified` channel there
#   GUARD_NAME  the guard's name in it
#   READER      an account to simulate reads from: a simulation accepts any
#               account, even one that does not exist, so reads need no identity
#
#   VEIL_TESTNET_RPC=<url>   another RPC for testnet, such as a local forwarder
#   VEIL_MAINNET_RPC=<url>   another RPC for mainnet

unset STELLAR_NETWORK STELLAR_RPC_URL STELLAR_NETWORK_PASSPHRASE

case "${1:-}" in
  testnet)
    RPC_URL="${VEIL_TESTNET_RPC:-https://soroban-testnet.stellar.org}"
    NET_ARGS=(--rpc-url "$RPC_URL" --network-passphrase "Test SDF Network ; September 2015")
    XLM=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
    REGISTRY=CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S
    ;;
  mainnet)
    RPC_URL="${VEIL_MAINNET_RPC:-https://mainnet.sorobanrpc.com}"
    NET_ARGS=(--rpc-url "$RPC_URL" --network-passphrase "Public Global Stellar Network ; September 2015")
    XLM=CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA
    REGISTRY=CDGXRABY27IUZ5Q5TCA3ALKMJL3QQYUHSD2K5M3APXPSJLCDPVZBZ6OJ
    ;;
  *)
    echo "The network must be testnet or mainnet, not '${1:-}'." >&2
    exit 1
    ;;
esac
GUARD_NAME=veil-price-guard
READER=GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
