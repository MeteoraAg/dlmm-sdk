import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKeyPairSignerFromBytes } from "@solana/kit";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

// bossj3JvwiNK7pvjr149DqdtJxf2gdygbcmEPTkb2F1
export const LOCAL_ADMIN_KEYPAIR = await createKeyPairSignerFromBytes(
  Uint8Array.from(
    JSON.parse(
      fs.readFileSync(
        path.join(
          repoRoot,
          "keys/localnet/admin-bossj3JvwiNK7pvjr149DqdtJxf2gdygbcmEPTkb2F1.json",
        ),
        "utf8",
      ),
    ),
  ),
);
