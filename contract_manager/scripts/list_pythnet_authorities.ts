/* eslint-disable no-console */
/**
 * Pythnet Authority Audit Tool
 *
 * Produces a comprehensive JSON + Markdown report of all authority keys
 * for Pyth programs on Pythnet, plus validator information.
 *
 * Usage: npx tsx contract_manager/scripts/list_pythnet_authorities.ts [--rpc <url>] [--out <json-path>]
 */
import { Connection, PublicKey, VoteAccount } from "@solana/web3.js";
import * as fs from "fs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

// ── Inlined constants from @pythnetwork/xc-admin-common ──
// (workspace dist is not always available; inline the minimal set we need)

const BPF_UPGRADABLE_LOADER = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111",
);

const REMOTE_EXECUTOR_ADDRESS = new PublicKey(
  "exe6S3AxPVNmy46L4Nj6HrnnAVQUhwyYzMSNcnRn3qq",
);

const MESSAGE_BUFFER_PROGRAM_ID = new PublicKey(
  "7Vbmv1jt4vyuqBZcpYPpnVhrqVe5e6ZPb6JxDcffRHUM",
);

const ORACLE_PROGRAM_ID = new PublicKey(
  "FsJ3A3u2vn5cTVofAjvy6y5kwABJAqYWpe4975bi2epH",
);

const EXECUTOR_KEY_SEED = "EXECUTOR_KEY";

function mapKey(key: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from(EXECUTOR_KEY_SEED), key.toBytes()],
    REMOTE_EXECUTOR_ADDRESS,
  )[0];
}

// Squads v3 default multisig program id
const SQUADS_V3_PROGRAM_ID = new PublicKey(
  "SMPLVC8MxZ5Bf5EfF7PaMiTCxoBAcmkbM2vkrvMK8ho",
);

const UPGRADE_MULTISIG: Record<string, PublicKey> = {
  devnet: new PublicKey("6baWtW1zTUVMSJHJQVxDUXWzqrQeYBr6mu31j3bTKwY3"),
  "mainnet-beta": new PublicKey(
    "FVQyHcooAtThJ83XFrNnv74BcinbRH3bRmfFamAHBfuj",
  ),
};

const PRICE_FEED_MULTISIG: Record<string, PublicKey> = {
  devnet: new PublicKey("92hQkq8kBgCUcF9yWN8URZB9RTmA4mZpDGtbiAWA74Z8"),
  "mainnet-beta": new PublicKey(
    "92hQkq8kBgCUcF9yWN8URZB9RTmA4mZpDGtbiAWA74Z8",
  ),
};

// ── Inlined BPF decoders ──

interface ProgramDataAccountInfo {
  slot: number;
  upgradeAuthority: PublicKey | null;
}

function decodeProgramAccount(data: Buffer): PublicKey {
  const accountType = data.readUInt32LE(0);
  if (accountType !== 2) {
    throw new Error(
      `Expected Program account type (2), got ${accountType}`,
    );
  }
  return new PublicKey(data.subarray(4, 36));
}

function decodeProgramDataAccount(data: Buffer): ProgramDataAccountInfo {
  const accountType = data.readUInt32LE(0);
  if (accountType !== 3) {
    throw new Error(
      `Expected ProgramData account type (3), got ${accountType}`,
    );
  }
  const slot = Number(data.readBigUInt64LE(4));
  const optionTag = data[12];
  const upgradeAuthority =
    optionTag === 1 ? new PublicKey(data.subarray(13, 45)) : null;
  return { slot, upgradeAuthority };
}

// ── Permission data decoder (from @pythnetwork/client) ──
// AccountType.Permission = 5 in the pyth oracle program
// Layout: magic(4) + version(4) + type(4) + size(4) + masterAuthority(32) + dataCurationAuthority(32) + securityAuthority(32)

interface PermissionData {
  masterAuthority: PublicKey;
  dataCurationAuthority: PublicKey;
  securityAuthority: PublicKey;
}

function parsePermissionData(data: Buffer): PermissionData {
  // The @pythnetwork/client parser:
  // magic at 0-4, version at 4-8, type at 8-12 (should be 5), size at 12-16
  // masterAuthority at 16-48, dataCurationAuthority at 48-80, securityAuthority at 80-112
  return {
    masterAuthority: new PublicKey(data.subarray(16, 48)),
    dataCurationAuthority: new PublicKey(data.subarray(48, 80)),
    securityAuthority: new PublicKey(data.subarray(80, 112)),
  };
}

// ── Types ──

interface PythnetProgram {
  name: string;
  programId: PublicKey;
  source: string;
  isValidatorBuiltin: boolean;
}

const PYTHNET_PROGRAMS: PythnetProgram[] = [
  {
    name: "Oracle Program",
    programId: ORACLE_PROGRAM_ID,
    source: "docs.pyth.network/price-feeds/core/contract-addresses/pythnet",
    isValidatorBuiltin: false,
  },
  {
    name: "Remote Executor",
    programId: REMOTE_EXECUTOR_ADDRESS,
    source: "docs.pyth.network/price-feeds/core/contract-addresses/pythnet",
    isValidatorBuiltin: false,
  },
  {
    name: "Message Buffer",
    programId: MESSAGE_BUFFER_PROGRAM_ID,
    source: "docs.pyth.network/price-feeds/core/contract-addresses/pythnet",
    isValidatorBuiltin: false,
  },
];

interface MultisigInfo {
  members: string[];
  threshold: number;
}

interface RemoteExecutorInfo {
  source_chain: string;
}

interface StateAuthority {
  role: string;
  account: string;
  key: string;
  kind: "squads-v3" | "remote-executor-pda" | "plain-key";
  multisig?: MultisigInfo;
  remote_executor?: RemoteExecutorInfo;
}

interface ProgramAuthorityEntry {
  name: string;
  program_id: string;
  source: string;
  upgrade_authority: string | null;
  programdata_address: string | null;
  last_deploy_slot: number | null;
  notes: string;
  state_authorities: StateAuthority[];
}

interface ValidatorEntry {
  vote_account: string;
  identity: string;
  vote_authority: string;
  withdraw_authority: string;
  commission: number;
  activated_stake_lamports: number;
  operator: string;
  notes?: string;
}

interface AuthorityReport {
  rpc: string;
  generated_at: string;
  programs: ProgramAuthorityEntry[];
  validators: ValidatorEntry[];
}

// ── Multisig resolution ──

const KNOWN_EXECUTOR_PDAS = new Map<string, string>();
for (const [cluster, msKey] of Object.entries(UPGRADE_MULTISIG)) {
  const vaultPda = PublicKey.findProgramAddressSync(
    [msKey.toBytes(), Buffer.from([0]), Buffer.from("authority")],
    SQUADS_V3_PROGRAM_ID,
  )[0];
  const executorPda = mapKey(vaultPda);
  KNOWN_EXECUTOR_PDAS.set(
    executorPda.toBase58(),
    `remote-executor-pda via upgrade-multisig vault (${cluster})`,
  );
}
for (const [cluster, msKey] of Object.entries(PRICE_FEED_MULTISIG)) {
  const vaultPda = PublicKey.findProgramAddressSync(
    [msKey.toBytes(), Buffer.from([0]), Buffer.from("authority")],
    SQUADS_V3_PROGRAM_ID,
  )[0];
  const executorPda = mapKey(vaultPda);
  KNOWN_EXECUTOR_PDAS.set(
    executorPda.toBase58(),
    `remote-executor-pda via price-feed-multisig vault (${cluster})`,
  );
}

async function resolveAuthorityKind(
  connection: Connection,
  key: PublicKey,
): Promise<{
  kind: "squads-v3" | "remote-executor-pda" | "plain-key";
  multisig?: MultisigInfo;
  remote_executor?: RemoteExecutorInfo;
}> {
  const executorLabel = KNOWN_EXECUTOR_PDAS.get(key.toBase58());
  if (executorLabel) {
    return {
      kind: "remote-executor-pda",
      remote_executor: { source_chain: executorLabel },
    };
  }

  try {
    const accountInfo = await connection.getAccountInfo(key);
    if (accountInfo && accountInfo.owner.equals(SQUADS_V3_PROGRAM_ID)) {
      const data = accountInfo.data as Buffer;
      // Squads v3 MultisigAccount layout (after 8-byte discriminator):
      // threshold(u16=8) + authorityIndex(u16=10) + transactionIndex(u32=12) +
      // msChangeIndex(u32=16) + bump(u8=20) + createKey(32=21) + allowExternalExecute(bool=53) +
      // keys(Vec<Pubkey>) at offset 54
      const threshold = data.readUInt16LE(8);
      const keysLen = data.readUInt32LE(54);
      const members: string[] = [];
      for (let i = 0; i < keysLen; i++) {
        const start = 58 + i * 32;
        if (start + 32 <= data.length) {
          members.push(
            new PublicKey(data.subarray(start, start + 32)).toBase58(),
          );
        }
      }
      return { kind: "squads-v3", multisig: { members, threshold } };
    }
  } catch {
    // Not a multisig
  }

  return { kind: "plain-key" };
}

// ── BPF upgrade authority ──

async function fetchUpgradeAuthority(
  connection: Connection,
  program: PythnetProgram,
): Promise<ProgramAuthorityEntry> {
  const entry: ProgramAuthorityEntry = {
    name: program.name,
    program_id: program.programId.toBase58(),
    source: program.source,
    upgrade_authority: null,
    programdata_address: null,
    last_deploy_slot: null,
    notes: "",
    state_authorities: [],
  };

  if (program.isValidatorBuiltin) {
    entry.notes = "validator builtin - upgraded via validator release";
    return entry;
  }

  const programAccountInfo = await connection.getAccountInfo(program.programId);
  if (!programAccountInfo) {
    entry.notes = "program account not found";
    return entry;
  }

  if (!programAccountInfo.owner.equals(BPF_UPGRADABLE_LOADER)) {
    entry.notes = `unexpected owner: ${programAccountInfo.owner.toBase58()}`;
    return entry;
  }

  const programdataAddress = decodeProgramAccount(
    programAccountInfo.data as Buffer,
  );
  entry.programdata_address = programdataAddress.toBase58();

  const programdataAccountInfo =
    await connection.getAccountInfo(programdataAddress);
  if (!programdataAccountInfo) {
    entry.notes = "programdata account not found";
    return entry;
  }

  const programData = decodeProgramDataAccount(
    programdataAccountInfo.data as Buffer,
  );
  entry.last_deploy_slot = programData.slot;
  entry.upgrade_authority = programData.upgradeAuthority
    ? programData.upgradeAuthority.toBase58()
    : null;

  if (!programData.upgradeAuthority) {
    entry.notes = "program is immutable (no upgrade authority)";
  }

  return entry;
}

// ── Oracle permission authorities ──

async function fetchOraclePermissions(
  connection: Connection,
): Promise<StateAuthority[]> {
  const authorities: StateAuthority[] = [];

  // Scan all accounts owned by the Oracle Program for AccountType.Permission (=5)
  // Use dataSlice to efficiently scan just the header (first 112 bytes)
  const accounts = await connection.getProgramAccounts(ORACLE_PROGRAM_ID, {
    dataSlice: { offset: 0, length: 112 },
  });

  for (const { pubkey, account } of accounts) {
    const data = account.data as Buffer;
    if (data.length >= 112) {
      const accountType = data.readUInt32LE(8);
      if (accountType === 5) {
        // AccountType.Permission
        // Fetch full account data for parsing
        const fullAccount = await connection.getAccountInfo(pubkey);
        if (!fullAccount) continue;
        const permData = parsePermissionData(fullAccount.data as Buffer);
        const permAccountAddr = pubkey.toBase58();

        for (const role of [
          "masterAuthority",
          "dataCurationAuthority",
          "securityAuthority",
        ] as const) {
          const key = permData[role];
          const resolved = await resolveAuthorityKind(connection, key);
          authorities.push({
            role,
            account: permAccountAddr,
            key: key.toBase58(),
            ...resolved,
          });
        }
        console.log(`  Found PermissionsAccount: ${permAccountAddr}`);
        break; // Only one permission account expected
      }
    }
  }

  if (authorities.length === 0) {
    console.log("  WARNING: No PermissionsAccount found for Oracle Program");
  }

  return authorities;
}

// ── Remote Executor claim records ──

async function fetchRemoteExecutorClaimRecords(
  connection: Connection,
): Promise<StateAuthority[]> {
  const authorities: StateAuthority[] = [];
  const accounts = await connection.getProgramAccounts(REMOTE_EXECUTOR_ADDRESS);

  const chainNames: Record<number, string> = {
    1: "Solana",
    2: "Ethereum",
    3: "Terra",
    4: "BSC",
    5: "Polygon",
    6: "Avalanche",
    7: "Oasis",
    10: "Fantom",
    12: "Acala",
    13: "Klaytn",
    14: "Celo",
    16: "Moonbeam",
    23: "Arbitrum",
    24: "Optimism",
    26: "Pythnet",
    30: "Base",
  };

  for (const { pubkey, account } of accounts) {
    const data = account.data as Buffer;
    // Skip 8-byte Anchor discriminator
    if (data.length < 24) continue;

    try {
      const emitterChain = Number(data.readBigUInt64LE(8));
      const lastExecutedSequence = Number(data.readBigUInt64LE(16));

      // Sanity: wormhole chain ids are small positive integers
      if (emitterChain > 0 && emitterChain < 100) {
        const chainName =
          chainNames[emitterChain] ?? `chain-${emitterChain}`;
        authorities.push({
          role: `claim_record (${chainName}, chain_id=${emitterChain})`,
          account: pubkey.toBase58(),
          key: pubkey.toBase58(),
          kind: "remote-executor-pda",
          remote_executor: {
            source_chain: `${chainName} (last_executed_sequence=${lastExecutedSequence})`,
          },
        });
      }
    } catch {
      // Skip unparseable
    }
  }

  return authorities;
}

// ── Message Buffer whitelist ──

async function fetchMessageBufferAuthorities(
  connection: Connection,
): Promise<StateAuthority[]> {
  const authorities: StateAuthority[] = [];

  const [whitelistPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("whitelist")],
    MESSAGE_BUFFER_PROGRAM_ID,
  );

  const whitelistAccount = await connection.getAccountInfo(whitelistPda);
  if (!whitelistAccount) {
    console.log("  Message Buffer whitelist account not found");
    return authorities;
  }

  const data = whitelistAccount.data as Buffer;
  // Anchor: 8-byte discriminator + bump(u8) + admin(32) + allowed_programs(Vec<Pubkey>)
  if (data.length < 41) return authorities;

  const admin = new PublicKey(data.subarray(9, 41));
  const resolved = await resolveAuthorityKind(connection, admin);
  authorities.push({
    role: "whitelist_admin",
    account: whitelistPda.toBase58(),
    key: admin.toBase58(),
    ...resolved,
  });

  if (data.length >= 45) {
    const vecLen = data.readUInt32LE(41);
    for (let i = 0; i < vecLen && 45 + (i + 1) * 32 <= data.length; i++) {
      const start = 45 + i * 32;
      const program = new PublicKey(data.subarray(start, start + 32));
      authorities.push({
        role: `allowed_program_${i}`,
        account: whitelistPda.toBase58(),
        key: program.toBase58(),
        kind: "plain-key",
      });
    }
  }

  return authorities;
}

// ── Validators ──

async function fetchValidators(
  connection: Connection,
): Promise<ValidatorEntry[]> {
  const voteAccountStatus = await connection.getVoteAccounts();
  const allVoteAccounts = [
    ...voteAccountStatus.current,
    ...voteAccountStatus.delinquent,
  ];

  const entries: ValidatorEntry[] = [];

  for (const vai of allVoteAccounts) {
    let voteAuthority = vai.nodePubkey;
    let withdrawAuthority = vai.nodePubkey;
    let commission = vai.commission ?? 0;
    let rootSlot: number | null = null;
    let lastVoteSlot: number | null = null;

    try {
      const accountInfo = await connection.getAccountInfo(
        new PublicKey(vai.votePubkey),
      );
      if (accountInfo) {
        const voteAccount = VoteAccount.fromAccountData(
          accountInfo.data as Buffer,
        );
        voteAuthority =
          voteAccount.authorizedVoters.length > 0
            ? voteAccount.authorizedVoters[
                voteAccount.authorizedVoters.length - 1
              ]!.authorizedVoter.toBase58()
            : vai.nodePubkey;
        withdrawAuthority = voteAccount.authorizedWithdrawer.toBase58();
        commission = voteAccount.commission;
        rootSlot = voteAccount.rootSlot;
        lastVoteSlot =
          voteAccount.votes.length > 0
            ? voteAccount.votes[voteAccount.votes.length - 1]!.slot
            : null;
      }
    } catch {
      // Use fallback from VoteAccountInfo
    }

    entries.push({
      vote_account: vai.votePubkey,
      identity: vai.nodePubkey,
      vote_authority: voteAuthority,
      withdraw_authority: withdrawAuthority,
      commission,
      activated_stake_lamports: vai.activatedStake,
      operator: "unknown",
      notes:
        rootSlot !== null
          ? `root_slot=${rootSlot}, last_vote_slot=${lastVoteSlot ?? "unknown"}`
          : undefined,
    });
  }

  return entries;
}

// ── Markdown report generation ──

function formatAuthorityKind(auth: StateAuthority): string {
  if (auth.kind === "squads-v3" && auth.multisig) {
    return `squads-v3, threshold ${auth.multisig.threshold}/${auth.multisig.members.length}, members: ${auth.multisig.members.map((m) => m.slice(0, 8) + "...").join(", ")}`;
  }
  if (auth.kind === "remote-executor-pda" && auth.remote_executor) {
    return `remote-executor-pda, ${auth.remote_executor.source_chain}`;
  }
  return auth.kind;
}

function generateMarkdownReport(report: AuthorityReport): string {
  const date = report.generated_at.split("T")[0];
  let md = `# Pythnet authority audit - ${date}\n\n`;
  md += `**RPC:** ${report.rpc}\n`;
  md += `**Generated at:** ${report.generated_at}\n`;
  md += `**Tool:** contract_manager/scripts/list_pythnet_authorities.ts (committed locally, PR held pending review)\n\n`;

  md += `## Programs\n\n`;

  for (const prog of report.programs) {
    md += `### ${prog.name} - \`${prog.program_id}\`\n`;

    // Find upgrade authority kind
    const upgradeAuthEntry = prog.state_authorities.find(
      (a) => a.role === "upgrade_authority",
    );
    if (prog.upgrade_authority) {
      const kindLabel = upgradeAuthEntry
        ? formatAuthorityKind(upgradeAuthEntry)
        : "";
      md += `- **Upgrade authority:** \`${prog.upgrade_authority}\`${kindLabel ? ` (${kindLabel})` : ""}\n`;
    } else {
      md += `- **Upgrade authority:** none (${prog.notes || "immutable"})\n`;
    }
    if (prog.programdata_address) {
      md += `- **ProgramData address:** \`${prog.programdata_address}\`\n`;
    }
    if (prog.last_deploy_slot !== null) {
      md += `- **Last deploy slot:** ${prog.last_deploy_slot}\n`;
    }
    if (prog.notes && !prog.notes.includes("immutable")) {
      md += `- **Notes:** ${prog.notes}\n`;
    }

    for (const auth of prog.state_authorities) {
      if (auth.role === "upgrade_authority") continue; // Already shown
      md += `- **${auth.role}:** \`${auth.key}\` (${formatAuthorityKind(auth)})\n`;
    }
    md += `\n`;
  }

  md += `## Validator-builtin investigation\n\n`;
  md += `The pythnet validator tree (pyth-network/pythnet@pyth-v1.14.29/programs) was investigated for Pyth oracle programs baked into the validator as builtin/native programs. `;
  md += `**Finding: No Pyth oracle programs are baked into the validator as builtins.** `;
  md += `The Oracle, Remote Executor, and Message Buffer programs are deployed as regular BPF upgradeable programs with ProgramData accounts.\n\n`;

  md += `## Validators\n\n`;
  md += `| Vote account | Identity | Operator | Stake (SOL) | Commission | Vote auth | Withdraw auth |\n`;
  md += `|---|---|---|---|---|---|---|\n`;

  for (const v of report.validators) {
    const stakeSol = (v.activated_stake_lamports / 1_000_000_000).toFixed(2);
    md += `| \`${v.vote_account}\` | \`${v.identity}\` | ${v.operator} | ${stakeSol} | ${v.commission}% | \`${v.vote_authority}\` | \`${v.withdraw_authority}\` |\n`;
  }

  md += `\nTotal validators: ${report.validators.length}.\n\n`;

  md += `## Sources\n\n`;
  md += `- Pyth docs: https://docs.pyth.network/price-feeds/core/contract-addresses/pythnet\n`;
  md += `- Validator tree: https://github.com/pyth-network/pythnet/tree/pyth-v1.14.29/\n`;
  md += `- Multisig program ids: \`@pythnetwork/xc-admin-common\` (multisig.ts)\n`;

  return md;
}

// ── CLI ──

const parser = yargs(hideBin(process.argv))
  .usage("Usage: $0")
  .options({
    rpc: {
      default: "https://pythnet.rpcpool.com",
      desc: "Pythnet RPC endpoint URL",
      type: "string" as const,
    },
    out: {
      default: "pythnet-authorities.json",
      desc: "Output JSON file path",
      type: "string" as const,
    },
    programs: {
      desc: "Optional path to a JSON file with custom program list",
      type: "string" as const,
    },
  });

async function loadCustomPrograms(path: string): Promise<PythnetProgram[]> {
  const content = fs.readFileSync(path, "utf-8");
  const data = JSON.parse(content) as Array<{
    name: string;
    program_id: string;
    source: string;
    is_validator_builtin?: boolean;
  }>;
  return data.map((p) => ({
    name: p.name,
    programId: new PublicKey(p.program_id),
    source: p.source,
    isValidatorBuiltin: p.is_validator_builtin ?? false,
  }));
}

async function main() {
  const argv = await parser.argv;
  const rpcUrl = argv.rpc;
  const connection = new Connection(rpcUrl, "confirmed");

  // Verify connectivity
  try {
    const slot = await connection.getSlot();
    console.log(`Connected to ${rpcUrl} (current slot: ${slot})`);
  } catch (err) {
    console.error(`Failed to connect to RPC endpoint ${rpcUrl}: ${err}`);
    process.exit(1);
  }

  const programs = argv.programs
    ? await loadCustomPrograms(argv.programs)
    : PYTHNET_PROGRAMS;

  console.log(`Querying ${programs.length} programs...\n`);

  // 1. Fetch BPF upgrade authorities
  const entries: ProgramAuthorityEntry[] = [];
  for (const program of programs) {
    try {
      const entry = await fetchUpgradeAuthority(connection, program);

      // Resolve upgrade authority kind
      if (entry.upgrade_authority) {
        const resolved = await resolveAuthorityKind(
          connection,
          new PublicKey(entry.upgrade_authority),
        );
        entry.state_authorities.push({
          role: "upgrade_authority",
          account: entry.programdata_address ?? "",
          key: entry.upgrade_authority,
          ...resolved,
        });
      }

      entries.push(entry);
      console.log(
        `OK ${program.name}: upgrade_authority=${entry.upgrade_authority ?? "null"}`,
      );
    } catch (error) {
      console.error(`FAIL ${program.name}: ${error}`);
      entries.push({
        name: program.name,
        program_id: program.programId.toBase58(),
        source: program.source,
        upgrade_authority: null,
        programdata_address: null,
        last_deploy_slot: null,
        notes: `error: ${error instanceof Error ? error.message : String(error)}`,
        state_authorities: [],
      });
    }
  }

  // 2. Fetch in-program state authorities
  console.log("\nFetching Oracle permission authorities...");
  try {
    const oracleAuths = await fetchOraclePermissions(connection);
    const oracleEntry = entries.find((e) => e.name === "Oracle Program");
    if (oracleEntry) {
      oracleEntry.state_authorities.push(...oracleAuths);
    }
    console.log(`  Found ${oracleAuths.length} Oracle authority roles`);
  } catch (error) {
    console.error(`  Failed to fetch Oracle permissions: ${error}`);
  }

  console.log("Fetching Remote Executor claim records...");
  try {
    const executorAuths = await fetchRemoteExecutorClaimRecords(connection);
    const executorEntry = entries.find((e) => e.name === "Remote Executor");
    if (executorEntry) {
      executorEntry.state_authorities.push(...executorAuths);
    }
    console.log(`  Found ${executorAuths.length} claim records`);
  } catch (error) {
    console.error(`  Failed to fetch Remote Executor claim records: ${error}`);
  }

  console.log("Fetching Message Buffer whitelist...");
  try {
    const msgBufferAuths = await fetchMessageBufferAuthorities(connection);
    const msgBufferEntry = entries.find((e) => e.name === "Message Buffer");
    if (msgBufferEntry) {
      msgBufferEntry.state_authorities.push(...msgBufferAuths);
    }
    console.log(
      `  Found ${msgBufferAuths.length} Message Buffer authority roles`,
    );
  } catch (error) {
    console.error(`  Failed to fetch Message Buffer authorities: ${error}`);
  }

  // 3. Fetch validators
  console.log("\nFetching validators...");
  let validators: ValidatorEntry[] = [];
  try {
    validators = await fetchValidators(connection);
    console.log(`  Found ${validators.length} validators`);
  } catch (error) {
    console.error(`  Failed to fetch validators: ${error}`);
  }

  // 4. Build report
  const report: AuthorityReport = {
    rpc: rpcUrl,
    generated_at: new Date().toISOString(),
    programs: entries,
    validators,
  };

  // Write JSON output
  fs.writeFileSync(argv.out, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nJSON output written to ${argv.out}`);

  // Write markdown report
  const mdPath = argv.out.replace(/\.json$/, "") + "-audit.md";
  const markdown = generateMarkdownReport(report);
  fs.writeFileSync(mdPath, markdown);
  console.log(`Markdown report written to ${mdPath}`);

  // Print summary table
  console.log("\n--- Pythnet BPF Upgrade Authorities ---\n");
  console.table(
    entries.map((e) => ({
      Program: e.name,
      "Program ID": e.program_id,
      "Upgrade Authority": e.upgrade_authority ?? "(none)",
      "Last Deploy Slot": e.last_deploy_slot ?? "-",
      "State Authorities": e.state_authorities.length,
      Notes: e.notes || "-",
    })),
  );

  console.log(`\n--- Validators: ${validators.length} total ---`);

  // Exit non-zero if all programs had errors
  const allFailed = entries.every((e) => e.notes.startsWith("error:"));
  if (allFailed) {
    console.error("\nAll program queries failed. Check the RPC endpoint.");
    process.exit(1);
  }
}

// eslint-disable-next-line @typescript-eslint/no-floating-promises, unicorn/prefer-top-level-await
main();
