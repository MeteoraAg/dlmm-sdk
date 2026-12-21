import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  extractPdasVisitor,
  rootNodeFromAnchorWithoutDefaultVisitor,
} from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import {
  createFromRoot,
  deduplicateIdenticalDefinedTypesVisitor,
  getCommonInstructionAccountDefaultRules,
  setFixedAccountSizesVisitor,
  setInstructionAccountDefaultValuesVisitor,
  transformU8ArraysToBytesVisitor,
} from "codama";

const root = fileURLToPath(new URL(".", import.meta.url));
const idl = JSON.parse(readFileSync(`${root}src/dlmm/idl/idl.json`, "utf8"));

// An optional account that is left out is absent, in the async builders as in
// the sync ones, so none of them is derived from its seeds.
for (const instruction of idl.instructions) {
  for (const account of instruction.accounts) {
    if (account.optional) {
      delete account.pda;
    }
    // A signer the program fixes to one address is passed by the caller: as a
    // default address it would be added without its signature.
    if (account.signer) {
      delete account.address;
    }
  }
}

// Codama renders the u128 constants through a JavaScript number, which rounds
// them. src/dlmm/constants reads the constants from the IDL instead.
idl.constants = [];

const codama = createFromRoot(rootNodeFromAnchorWithoutDefaultVisitor(idl));
codama.update(extractPdasVisitor());
codama.update(deduplicateIdenticalDefinedTypesVisitor());
codama.update(setFixedAccountSizesVisitor());
// Codama's common rules default `tokenProgram` to the SPL Token program. Where
// the program takes any token program in that account, its builder takes it
// from the caller. Where it takes only SPL Token, the IDL names its address.
const accountDefaultRules = getCommonInstructionAccountDefaultRules().filter(
  (rule) => !rule.account.test("tokenProgram"),
);
codama.update(setInstructionAccountDefaultValuesVisitor(accountDefaultRules));
codama.update(transformU8ArraysToBytesVisitor());

await codama.accept(
  renderVisitor(root, {
    generatedFolder: "src/generated",
    kitImportStrategy: "rootOnly",
    syncPackageJson: false,
  }),
);

// Builders leave the configured program address in place of an absent optional
// account, so parsers must look for that one.
const instructionsFolder = `${root}src/generated/instructions`;
for (const name of readdirSync(instructionsFolder)) {
  const file = `${instructionsFolder}/${name}`;
  const source = readFileSync(file, "utf8");
  writeFileSync(
    file,
    source.replace(
      "accountMeta.address === LB_CLMM_PROGRAM_ADDRESS",
      "accountMeta.address === instruction.programAddress",
    ),
  );
}
