import { getConfig } from "../../config.js";

/**
 * The COSMO integration master switch (`COSMO_INTEGRATION_ENABLED`, off by
 * default). While it is off no integration table is written, the
 * `/api/integrations/v1/*` routes answer 404 and the delivery worker does not
 * start, so the existing candidate and HR flows behave exactly as before.
 */
let override: boolean | undefined;

export function isCosmoIntegrationEnabled(): boolean {
  return override ?? getConfig().COSMO_INTEGRATION_ENABLED;
}

/** Test hook: force the switch on or off (undefined restores the environment value). */
export function setCosmoIntegrationEnabledForTests(value: boolean | undefined): void {
  override = value;
}
