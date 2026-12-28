/**
 * What is typed as an amount, with a comma for the decimals as many people write
 * them. "1,000" pasted in one piece can be a thousand or one, so it stays as it
 * is, and the form asks for it in numbers. "0,125" can only be decimals. Nothing
 * else is changed or left out.
 */
export const typedAmount = (text: string) => {
  const typed = text.trim()
  return /^\d*,\d*$/.test(typed) && !/[1-9]\d*,\d{3}$/.test(typed) ? typed.replace(',', '.') : typed
}
