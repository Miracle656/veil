/** A visitor: a browser of their own with a software passkey, and what they do on a page, step by step. */
import { chromium } from '@playwright/test'

const WAIT = 120_000

/** What went wrong, on the agent's page and in a page's form. */
const REFUSED = '.veil-agent [role="alert"], .veil-job [role="alert"]'

const oneLine = (text) => text.replace(/\s+/g, ' ').trim()

/** Chrome if it is installed, otherwise the Chromium that Playwright downloads. */
export async function openBrowser({ watch }) {
  const options = { headless: !watch, slowMo: watch ? 250 : 0 }
  try {
    return await chromium.launch({ ...options, channel: 'chrome' })
  } catch {
    try {
      return await chromium.launch(options)
    } catch {
      console.error('No Chrome found. Install one for this command with: npx playwright install chromium')
      process.exit(1)
    }
  }
}

export async function openVisitor(browser, { name, url }) {
  const started = Date.now()
  const steps = []
  const seen = new Set()

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  // This wallet is nobody's: it stays out of the count of new wallets.
  await context.route(/supabase/, (route) => route.abort())
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem('veil_seen_tutorial', '1')
    } catch {
      // A page without storage has no tutorial to skip.
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(WAIT)

  // Chrome's own test authenticator: it makes and uses real passkeys, and approves each request by itself.
  const devtools = await context.newCDPSession(page)
  await devtools.send('WebAuthn.enable', { enableUI: false })
  await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  })

  const visitor = {
    page,
    context,
    steps,

    /** Goes to a page of the site. On the live site that switches this browser to testnet. */
    async open(path) {
      await page.goto(url + path, { waitUntil: 'networkidle' })
      const testMoney = page.locator('button:visible, a:visible').filter({ hasText: /Try it with test money/i })
      // The buttons work once React has taken the page over.
      await page.waitForTimeout(1500)
      if (await testMoney.count()) {
        await testMoney.first().click()
        await page.waitForLoadState('networkidle')
        await page.waitForTimeout(1500)
      }
    },

    /** Presses a button or a link, once it can be pressed. Text means exactly that name. */
    async press(label, on = page) {
      const button =
        typeof label === 'string'
          ? on.getByRole('button', { name: label, exact: true }).first()
          : on.locator('button:visible, a:visible').filter({ hasText: label }).first()
      await button.waitFor()
      await on.waitForFunction(
        (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true',
        await button.elementHandle(),
        { timeout: WAIT },
      )
      await button.click()
    },

    /** Presses a button, waits for the notice with which the page answers, and notes it as a step. */
    async act(button) {
      const notice = page.locator('.veil-say')
      const old = notice.getByRole('button', { name: 'Dismiss' })
      if (await old.count()) await old.click()
      await visitor.press(button)
      await notice.waitFor()
      const said = `"${oneLine(await notice.locator('p').first().innerText())}"`
      if ((await notice.getAttribute('role')) !== 'status') throw new Error(`The page says: ${said}`)
      await visitor.did(said)
      // The page reads the new balances.
      await page.waitForTimeout(2500)
    },

    /** Waits until the page says something, and stops if it says that what was pressed did not work. */
    async reads(pattern) {
      await page.waitForFunction(
        ([wanted, refused]) =>
          new RegExp(wanted, 'i').test(document.body.innerText.replace(/\s+/g, ' ')) ||
          document.querySelector(refused)?.innerText.trim(),
        [pattern.source, REFUSED],
        { timeout: WAIT },
      )
      const said = oneLine(await page.locator('body').innerText()).match(new RegExp(pattern.source, 'i'))
      if (!said) throw new Error(`The page says: "${oneLine(await page.locator(REFUSED).first().innerText())}"`)
      return said[0].trim()
    },

    async makeWallet() {
      await visitor.press(/Create wallet/i)
      await visitor.press(/Open wallet/i)
      await page.waitForTimeout(2000)
      await visitor.did('made a wallet with a passkey')
    },

    /** Notes a step, with the transactions that the page has shown since the last one. */
    async did(what, on = page) {
      const links = await on.locator('a[href*="/tx/"]').evaluateAll((all) => all.map((a) => a.href.split('/').pop()))
      const hashes = [...new Set(links)].filter((hash) => /^[0-9a-f]{64}$/.test(hash) && !seen.has(hash))
      hashes.forEach((hash) => seen.add(hash))
      steps.push({ what, hashes })
      console.log(`${String(Math.round((Date.now() - started) / 1000)).padStart(4)} s  ${name}: ${what}`)
    },
  }
  return visitor
}
