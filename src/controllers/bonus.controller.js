export const updateLives = (user) => {
  try {
    const BONUS_INTERVAL = 4 * 60 * 60 * 1000; // 4 hours in ms

    const now = Date.now();
    const lastBonusTime = user.lastBonusTime
      ? new Date(user.lastBonusTime).getTime()
      : 0;

    // Calculate next bonus time: lastBonusTime + 4 hours
    const nextBonusTime = lastBonusTime + BONUS_INTERVAL;
    
    // Calculate time remaining until next bonus
    const nextBonusIn = Math.max(0, nextBonusTime - now);

    console.log('Next bonus time:',nextBonusTime);
    return {
      nextBonusIn, // ms until next bonus
    };
  } catch (error) {
    console.error('Error calculating next bonus:', error.message);
    return { nextBonusIn: null };
  }
};

export const getLivesStatus = async (req, res) => {
  try {
    const livesData = await updateLives(req.user);
    return res.status(200).send({ data: livesData });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
};
