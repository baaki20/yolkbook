import { defineComputeConfig } from "@prisma/compute-sdk/config";

export default defineComputeConfig({
  app: {
    name: "yolkbook-egg-business-tracker",
    framework: "bun",
    entry: "server.js",
    httpPort: 3000,
  },
});
