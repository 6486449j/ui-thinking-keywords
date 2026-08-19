/**
 * Package-owned invariant companion for
 * `@deepseek-ai/dsh-client-ui-thinking-keywords`.
 * @module @deepseek-ai/dsh-client-ui-thinking-keywords/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-thinking-keywords'

/** Cordis companion plugin name. */
export const name = 'client-ui-thinking-keywords-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: every DOM node this plugin injects (block bars and
 * workspace dot toggles) carries a package-owned data attribute and is
 * rebuilt idempotently from the live DOM on each scan; the MutationObserver
 * and CSS Custom Highlight registrations dispose with the plugin fiber.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
