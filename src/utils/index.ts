import Tournament from "../models/Tournament";
import crypto from 'crypto';

const ALGO = 'aes-256-gcm';
const SECRET = crypto.randomBytes(32); // store securely
const IV_LEN = 12;

export function encryptJSON(obj) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, SECRET, iv);
  const json = JSON.stringify(obj);
  const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decryptJSON(base64) {
  const data = Buffer.from(base64, 'base64');
  const iv = data.subarray(0, IV_LEN);
  const tag = data.subarray(IV_LEN, IV_LEN + 16);
  const encrypted = data.subarray(IV_LEN + 16);

  const decipher = crypto.createDecipheriv(ALGO, SECRET, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}


export const getTournamentStakeRequirement = async (tournamentId: string, baseAmount: number) => {
  const tournament = await Tournament.findById(tournamentId).lean();
  if (!tournament) return baseAmount; // fallback: at least 1 match
  return baseAmount; 
};