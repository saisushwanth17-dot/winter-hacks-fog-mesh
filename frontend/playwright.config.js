import { defineConfig } from "@playwright/test";

// Ensure local loopback checks never route through an upstream HTTP_PROXY
if (!String(process.env.NO_PROXY || "").includes("127.0.0.1")) {
  process.env.NO_PROXY = [process.env.NO_PROXY, "127.0.0.1", "localhost"]
    .filter(Boolean)
    .join(",");
}

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:14273",
    trace: "off",
    screenshot: "off",
    headless: true,
  },
  webServer: {
    command: "npm.cmd run preview -- --host 127.0.0.1 --port 14273 --strictPort",
    url: "http://127.0.0.1:14273",
    reuseExistingServer: false,
    timeout: 30000,
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
});
