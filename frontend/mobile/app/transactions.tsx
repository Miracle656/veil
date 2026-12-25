import { useLocalSearchParams } from 'expo-router';

import { GoHome } from '../components/GoHome';

/** Where notifications lead: Activity, with the payment it was about open. */
export default function Transactions() {
  const { eventId, eventType } = useLocalSearchParams<{ eventId?: string; eventType?: string }>();
  return <GoHome to={{ pathname: '/activity', params: { ...(eventId && { eventId }), ...(eventType && { eventType }) } }} />;
}
