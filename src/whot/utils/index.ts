import crypto from 'crypto';
import Tournament from '@common/models/Tournament.js';

const ALGO = 'aes-256-cbc';
const SECRET = Buffer.from(
  'a27a120adfbc9f727c187748fff44547e1ee72f09481c8a965d62ed1c02e6ea3',
  'hex',
);
const IV_LEN = 16;

export function encryptJSON(obj) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, SECRET, iv);
  const json = JSON.stringify(obj);
  const encrypted = Buffer.concat([
    cipher.update(json, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, encrypted]).toString('base64'); // no tag
}

export const getTournamentStakeRequirement = async (
  tournamentId: string,
  baseAmount: number,
) => {
  const tournament = await Tournament.findById(tournamentId).lean();
  if (!tournament) return baseAmount; // fallback: at least 1 match
  return baseAmount;
};

export function decryptJSON(base64) {
  const data = Buffer.from(base64, 'base64');
  const iv = data.subarray(0, IV_LEN);
  const encrypted = data.subarray(IV_LEN);
  const decipher = crypto.createDecipheriv(ALGO, SECRET, iv);
  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}
