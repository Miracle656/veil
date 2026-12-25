// Copied from frontend/wallet/lib/testnetStorage.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Whether storage on testnet is dear right now, read from the network's own
 * settings in one call that sends nothing. The price per KB rises slowly up to
 * the network's target size and steeply above it (CAP-66).
 */
import { rpc, xdr } from '@stellar/stellar-sdk'

const TESTNET_RPC = 'https://soroban-testnet.stellar.org'
/** Dear: this many times the price at the target size, below which it is never more than that. */
const DEAR = 10

const setting = (configSettingId: xdr.ConfigSettingId) => xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId }))

/** False too when it cannot be read: nothing is said then. */
export async function storageIsDear(server = new rpc.Server(TESTNET_RPC)): Promise<boolean> {
  try {
    const { entries } = await server.getLedgerEntries(
      setting(xdr.ConfigSettingId.configSettingContractLedgerCostV0()),
      setting(xdr.ConfigSettingId.configSettingLiveSorobanStateSizeWindow()),
    )
    let cost: xdr.ConfigSettingContractLedgerCostV0 | undefined
    let sizes: number[] = []
    for (const { val } of entries) {
      const entry = val.configSetting()
      if (entry.switch() === xdr.ConfigSettingId.configSettingContractLedgerCostV0()) cost = entry.contractLedgerCost()
      else sizes = entry.liveSorobanStateSizeWindow().map((size) => Number(size.toString()))
    }
    if (!cost || sizes.length === 0) return false
    const target = Number(cost.sorobanStateTargetSizeBytes().toString())
    const low = Number(cost.rentFee1KbSorobanStateSizeLow().toString())
    const high = Number(cost.rentFee1KbSorobanStateSizeHigh().toString())
    const size = sizes.reduce((sum, each) => sum + each, 0) / sizes.length
    const over = Math.max(0, size - target) / target
    return high + (high - low) * cost.sorobanStateRentFeeGrowthFactor() * over >= DEAR * high
  } catch {
    return false
  }
}
