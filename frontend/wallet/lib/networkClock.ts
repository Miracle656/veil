/** The clock that a transaction's last moment is set by (lib/txValidity.ts): the network's own, also where a transaction goes through a node and not through Horizon. */
import { Horizon } from '@stellar/stellar-sdk'

import { getNetwork } from './network'

export const networkClock = () => new Horizon.Server(getNetwork().horizonUrl)
