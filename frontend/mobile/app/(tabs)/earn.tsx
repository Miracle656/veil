import { Redirect } from 'expo-router';

/** Lending is Yield, a card of Home. What was lent here before is there too, to take out. Old links and the assistant still come by this address. */
export default function Earn() {
  return <Redirect href={'/dashboard?tool=yield' as never} />;
}
