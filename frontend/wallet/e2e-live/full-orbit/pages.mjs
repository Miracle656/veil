/** The hackathon's pages, and what a visitor does on each: the README's "Try it" steps, one after the other. */

async function perps(visitor) {
  const { page } = visitor
  await visitor.open('/perps')
  await visitor.makeWallet()

  await visitor.act('Get 10 test USDC')
  await page.locator('#perps-margin').fill('2')
  await page.getByRole('radiogroup', { name: 'Leverage' }).getByRole('radio', { name: /^5x?$/ }).first().click()
  await visitor.act('Open 5x long')
  await visitor.act(/^Close$/)
}

async function yieldRouter(visitor) {
  const { page } = visitor
  const choose = (group, name) =>
    page.getByRole('radiogroup', { name: group }).locator('button, label').filter({ hasText: name }).first().click()

  await visitor.open('/yield')
  await visitor.makeWallet()
  await visitor.reads(/Test XLM free\s*[\d,]+\.\d\d/)

  await visitor.press(/^Get USDC \(Blend test\) first$/)
  await page.locator('#yield-xlm').fill('3000')
  await visitor.reads(/No less than\s*\d{2,}\.\d+ USDC/)
  await visitor.act(/^Get USDC \(Blend test\)$/)

  await choose('Put it into', 'DeFindex USDC vault')
  await visitor.press('Max')
  await visitor.act(/^Put into DeFindex USDC vault$/)

  await choose('What to do', 'Move')
  await visitor.act(/^Move [\d.,]+ to Testnet v2\.1$/)

  await choose('What to do', 'Withdraw')
  await visitor.act(/^Withdraw all from Testnet v2\.1$/)
}

async function agentLimits(visitor) {
  const { page } = visitor
  await visitor.open('/agent-limits')
  await visitor.press('Make a test passkey')
  await visitor.reads(/Now create the test wallet/)
  const feesPaid = /Veil pays the network fees/.test(await page.locator('.veil-agent').innerText())
  await visitor.press('Create the test wallet')
  await visitor.reads(/Now give the agent its key/)
  await visitor.did(`made a v2 wallet with a passkey${feesPaid ? '. Veil paid its fees' : ''}`)

  await page.getByTestId('limit-input').fill('3')
  const shops = page.getByRole('group', { name: 'Shops it may pay' }).getByRole('button')
  for (const shop of await shops.all()) {
    const wanted = /Cafe/.test(await shop.innerText())
    if ((await shop.getAttribute('aria-pressed')) !== String(wanted)) await shop.click()
  }
  await visitor.press('Give the agent its key')
  await page.getByRole('region', { name: 'What the agent does' }).waitFor()
  await page.waitForTimeout(2500)
  await visitor.did('gave an agent its key: 3 XLM a day, and one shop, Cafe')

  await page.getByRole('button', { name: /from Cafe$/ }).first().click()
  await visitor.reads(/Bought from Cafe over x402 for 1 XLM/)
  await visitor.did('the agent bought from Cafe over x402')

  await page.getByRole('button', { name: /from Bookshop$/ }).first().click()
  const refused = await visitor.reads(/Refused by the wallet\. Bookshop[^.]*\./)
  await visitor.did(`the agent tried Bookshop: "${refused}"`)

  const assistant = page.getByTestId('assistant')
  const off = (await assistant.innerText()).match(/[^.]*not set up on this server\./)
  if (off) return visitor.did(`did not ask the assistant: "${off[0].trim()}"`)
  const bought = page.locator('a[href*="/tx/"]')
  const before = await bought.count()
  await page.getByTestId('assistant-question').fill('Get me lunch')
  await visitor.press('Ask')
  await page.waitForTimeout(1000)
  await page.waitForFunction(
    () => !/Working…/.test(document.querySelector('[data-testid="assistant"]')?.innerText ?? 'Working…'),
  )
  await page.waitForTimeout(1500)
  if ((await bought.count()) === before) {
    const answer = (await page.getByTestId('assistant-answer').innerText()).replace(/\s+/g, ' ')
    throw new Error(`The assistant bought nothing: "${answer.slice(0, 300)}"`)
  }
  await visitor.did('asked the assistant "Get me lunch", and it chose and paid')
}

async function depositAddresses(visitor) {
  const { page, context } = visitor
  await visitor.open('/receive/addresses')
  await visitor.makeWallet()

  await page.getByPlaceholder('Kemi, or Invoice 104').fill('Kemi')
  await page.locator('button:visible, label:visible').filter({ hasText: /^XLM$/ }).first().click()
  await page.getByPlaceholder('Any amount').fill('5')
  await visitor.press('Make address')
  await visitor.did('made an address for Kemi, who owes 5 XLM')

  const [payPage] = await Promise.all([context.waitForEvent('page'), visitor.press(/^Pay page/)])
  await payPage.waitForLoadState('networkidle')
  await payPage.waitForTimeout(1500)
  await visitor.press('Pay with test money', payPage)
  await payPage.locator('a[href*="/tx/"]').first().waitFor()
  await visitor.did('Kemi paid on the page behind the link, with no wallet', payPage)

  await visitor.reads(/5 XLM .{0,40}Paid/)
  await visitor.did('the list says "Paid" beside Kemi')
}

async function payPerUse(visitor) {
  await visitor.open('/pay-per-use')
  await visitor.makeWallet()

  await visitor.press('Get 0.05 test USDC')
  await visitor.reads(/Added 0\.05 test USDC/)
  await visitor.did('got 0.05 test USDC to pay with')

  await visitor.press('Check the price')
  const price = await visitor.reads(/It costs [\d.]+ USDC/)
  await visitor.press(/^Pay [\d.]+ USDC and get it$/)
  const answer = await visitor.reads(/It answered Paid [\d.]+ USDC/)
  await visitor.did(`"${price}." The wallet paid: "${answer}."`)
}

async function noSeedPhrase(visitor) {
  await visitor.open('/v2-test')
  await visitor.press('Make a test passkey')
  await visitor.reads(/You use a test passkey/)
  await visitor.press('Check it')
  await visitor.reads(/This passkey can do it/)
  await visitor.press('Create the wallet')
  await visitor.reads(/The wallet is there/)
  await visitor.did('made a wallet whose keys come from the passkey')

  await visitor.press('Pay 1 XLM')
  await visitor.reads(/Fee taken from it None/)
  const fee = await visitor.reads(/[\d.]+ XLM, paid by (Veil|the test account)/)
  await visitor.did(`it paid 1 XLM and no fee. The network's fee: ${fee}`)
}

export const PAGES = {
  perps: { title: 'Perps, priced by three oracles (/perps)', visit: perps },
  yield: { title: 'Yield router (/yield)', visit: yieldRouter },
  agent: { title: 'Agent wallet with real limits (/agent-limits)', visit: agentLimits },
  addresses: { title: 'Deposit addresses (/receive/addresses)', visit: depositAddresses },
  wallet: { title: 'No seed phrase, no fees (/v2-test)', visit: noSeedPhrase },
  x402: { title: 'Pay per use (/pay-per-use)', visit: payPerUse },
}

/** Every page that a visit opens. The last stands for the one behind Kemi's link. */
export const PATHS = ['/perps', '/yield', '/agent-limits', '/receive/addresses', '/v2-test', '/pay-per-use', '/pay/kemi?n=testnet']
