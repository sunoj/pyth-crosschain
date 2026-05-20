# Pythnet Authority Audit Tool

Lists the BPF upgrade authorities, in-program state authorities, and validators for known Pyth programs deployed on Pythnet.

## Usage

```bash
pnpm --filter @pythnetwork/contract-manager exec ts-node scripts/list_pythnet_authorities.ts
```

### CLI Options

| Flag | Default | Description |
|------|---------|-------------|
| `--rpc <url>` | `https://pythnet.rpcpool.com` | Pythnet RPC endpoint |
| `--out <path>` | `pythnet-authorities.json` | Output JSON file path |
| `--programs <path>` | _(built-in list)_ | Custom program list JSON |

### Custom Program List

Supply a JSON file with `--programs` to override the built-in list:

```json
[
  {
    "name": "My Program",
    "program_id": "<base58 pubkey>",
    "source": "description of where this ID comes from",
    "is_validator_builtin": false
  }
]
```

## Program Registry

The built-in program list is sourced from:
- **[Pyth documentation](https://docs.pyth.network/price-feeds/core/contract-addresses/pythnet)** for program IDs
- **Existing repo constants** (`@pythnetwork/xc-admin-common`) for `REMOTE_EXECUTOR_ADDRESS` and `MESSAGE_BUFFER_PROGRAM_ID`

Current programs:
| Name | Program ID |
|------|-----------|
| Oracle Program | `FsJ3A3u2vn5cTVofAjvy6y5kwABJAqYWpe4975bi2epH` |
| Remote Executor | `exe6S3AxPVNmy46L4Nj6HrnnAVQUhwyYzMSNcnRn3qq` |
| Message Buffer | `7Vbmv1jt4vyuqBZcpYPpnVhrqVe5e6ZPb6JxDcffRHUM` |

## What the Tool Audits

1. **BPF upgrade authorities** for each program (who can upgrade the deployed binary)
2. **In-program state authorities:**
   - Oracle: `masterAuthority`, `dataCurationAuthority`, `securityAuthority` from PermissionsAccount
   - Remote Executor: ClaimRecord accounts per remote chain
   - Message Buffer: Whitelist admin and allowed programs
3. **Multisig resolution** for each authority key (Squads v3 members/threshold)
4. **Validators:** all Pythnet validators with their identity, vote authority, withdraw authority, commission, and stake

## Extending

To add a new program, edit `contract_manager/src/core/pythnet-programs.ts` and add an entry to the `PYTHNET_PROGRAMS` array. If the program is a validator builtin (no ProgramData account), set `isValidatorBuiltin: true`.
