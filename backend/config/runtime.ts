export type RuntimeMode = "live" | "offline";

const configuredMode = (process.env.TELEMETRY_MODE ?? "live").trim().toLowerCase();

if (configuredMode !== "live" && configuredMode !== "offline") {
  throw new Error(`invalid TELEMETRY_MODE: ${configuredMode}`);
}

export const RUNTIME_MODE: RuntimeMode = configuredMode;
export const OFFLINE_MODE = RUNTIME_MODE === "offline";
