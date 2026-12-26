import { Linking } from 'react-native';

import { SUPPORT_EMAIL, supportMail, writeToSupport } from '../support';

it('writes to the one address of support, with the reference and nothing else', () => {
  const mail = new URL(supportMail('veil_a&b 1'));
  expect(mail.protocol + mail.pathname).toBe(`mailto:${SUPPORT_EMAIL}`);
  expect(mail.searchParams.get('subject')).toBe('Veil, reference veil_a&b 1');
  expect(mail.searchParams.get('body')).toBe('Reference: veil_a&b 1\n\nWhat happened:\n');
  expect([...mail.searchParams.keys()]).toEqual(['subject', 'body']);
});

it('says when the phone has no mail app', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockRejectedValueOnce(new Error('No Activity found'));
  expect(await writeToSupport('r')).toBe(false);
  open.mockResolvedValueOnce(true);
  expect(await writeToSupport('r')).toBe(true);
  open.mockRestore();
});
