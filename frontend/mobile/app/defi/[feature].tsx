import { Redirect, useLocalSearchParams } from 'expo-router';

import { GoHome } from '../../components/GoHome';
import { isTool } from '../../components/home/tools';

/** `/defi/yield` opens Home with that card open. An old or mistyped name gets the deck. */
export default function DefiFeature() {
  const { feature } = useLocalSearchParams<{ feature?: string }>();
  return isTool(feature) ? <GoHome to={{ pathname: '/dashboard', params: { tool: feature } }} /> : <Redirect href="/defi" />;
}
