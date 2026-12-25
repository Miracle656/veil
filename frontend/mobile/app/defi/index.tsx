import { useEffect } from 'react';

import { GoHome } from '../../components/GoHome';
import { setWalletMode } from '../../lib/walletMode';

/** An address for DeFi, which is Home's other side. */
export default function Defi() {
  useEffect(() => void setWalletMode('defi'), []);
  return <GoHome to="/dashboard" />;
}
