import { PublicKey } from "@solana/web3.js";
import {
  MESSAGE_BUFFER_PROGRAM_ID,
  REMOTE_EXECUTOR_ADDRESS,
} from "@pythnetwork/xc-admin-common";

export interface PythnetProgram {
  name: string;
  programId: PublicKey;
  source: string;
  isValidatorBuiltin: boolean;
}

const ORACLE_PROGRAM_ID = new PublicKey(
  "FsJ3A3u2vn5cTVofAjvy6y5kwABJAqYWpe4975bi2epH",
);

export const PYTHNET_PROGRAMS: PythnetProgram[] = [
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
