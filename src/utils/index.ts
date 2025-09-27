import Tournament from "../models/Tournament";

export const getTournamentStakeRequirement = async (tournamentId: string, baseAmount: number) => {
  const tournament = await Tournament.findById(tournamentId).lean();
  if (!tournament) return baseAmount; // fallback: at least 1 match
  return baseAmount * tournament.matchFormat; 
};