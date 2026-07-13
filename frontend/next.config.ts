import type { NextConfig } from "next";
import os from "node:os";

function localDevOrigins(): string[] {
  const origins = new Set<string>(["localhost", "127.0.0.1", "localhost:3000", "127.0.0.1:3000"]);

  const fromEnv = process.env.ALLOWED_DEV_ORIGINS?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (fromEnv?.length) {
    fromEnv.forEach((origin) => origins.add(origin));
    return [...origins];
  }

  const interfaces = os.networkInterfaces();
  for (const addresses of Object.values(interfaces)) {
    if (!addresses) {
      continue;
    }

    for (const address of addresses) {
      if (address.family !== "IPv4" || address.internal) {
        continue;
      }

      origins.add(address.address);
      origins.add(`${address.address}:3000`);
    }
  }

  return [...origins];
}

const nextConfig: NextConfig = {
  allowedDevOrigins: localDevOrigins(),
};

export default nextConfig;
