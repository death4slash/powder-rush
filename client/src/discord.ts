// Discord Activity glue: handshake, login, landscape lock, thermal updates.
// Outside Discord (a normal browser tab) the game runs in practice mode.
import { DiscordSDK, Common } from "@discord/embedded-app-sdk";

export interface DiscordSession {
  sdk: DiscordSDK;
  /** null when the Discord login didn't go through (the race still works, under a made-up name) */
  username: string | null;
  userId: string | null;
  /** Same for everyone who joins this launch; becomes the game room id. */
  instanceId: string;
}

/** Discord loads Activities with a frame_id query parameter. */
export function inDiscord(): boolean {
  return new URLSearchParams(location.search).has("frame_id");
}

export async function connectDiscord(onThermal: (state: number) => void): Promise<DiscordSession> {
  const clientId = import.meta.env.VITE_DISCORD_CLIENT_ID;
  if (!clientId) throw new Error("VITE_DISCORD_CLIENT_ID is missing from .env");

  const sdk = new DiscordSDK(clientId);
  await sdk.ready();

  // Landscape on phones. The Developer Portal default applies before this runs too.
  const L = Common.OrientationLockStateTypeObject.LANDSCAPE;
  sdk.commands
    .setOrientationLockState({ lock_state: L, picture_in_picture_lock_state: L, grid_lock_state: L })
    .catch(() => {});

  sdk
    .subscribe("THERMAL_STATE_UPDATE", (data: { thermal_state: number }) => onThermal(data.thermal_state))
    .catch(() => {}); // older clients or desktop may not support it

  // The room comes from the launch (instanceId), not the login, so everyone in the
  // voice channel lands in the same lobby even if signing in fails.
  try {
    const auth = await login(sdk, clientId);
    return { sdk, username: auth.user.global_name ?? auth.user.username, userId: auth.user.id, instanceId: sdk.instanceId };
  } catch (err) {
    console.warn("Discord sign-in failed; racing under a made-up name", err);
    return { sdk, username: null, userId: null, instanceId: sdk.instanceId };
  }
}

async function login(sdk: DiscordSDK, clientId: string) {
  const { code } = await sdk.commands.authorize({
    client_id: clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    scope: ["identify"],
  });

  // Discord's proxy routes /.proxy/* through your URL Mappings to the token server.
  const res = await fetch("/.proxy/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw new Error(`token exchange failed (${res.status})`);
  const { access_token } = (await res.json()) as { access_token: string };

  return sdk.commands.authenticate({ access_token });
}
