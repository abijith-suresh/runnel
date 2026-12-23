import { chromium } from "@playwright/test";

/** CI runs the browser in a container and gives its address. */
export function openChromium() {
  const { PW_TEST_CONNECT_WS_ENDPOINT, RUNNEL_BROWSER_EXECUTABLE_PATH } = process.env;
  return PW_TEST_CONNECT_WS_ENDPOINT
    ? chromium.connect(PW_TEST_CONNECT_WS_ENDPOINT, { timeout: 30_000 })
    : chromium.launch({ executablePath: RUNNEL_BROWSER_EXECUTABLE_PATH });
}
