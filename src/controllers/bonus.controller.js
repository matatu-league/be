
export const updateLives = async (user) => {
  const now = Date.now();
  let lastBonus = user.lastBonusTime ? user.lastBonusTime.getTime() : 0;
  let lives = user.lives || 0;

  // 1 coin per minute, max 4
  const BONUS_INTERVAL = 1 * 60 * 1000; // 1 minute in ms
  const MAX_BONUS = 4;

  // Add coins if enough time has passed
  while (now - lastBonus >= BONUS_INTERVAL && lives < MAX_BONUS) {
    lives += 1;
    lastBonus += BONUS_INTERVAL;
  }

  if (lives !== user.lives) {
    user.lives = lives;
    user.lastBonusTime = new Date(lastBonus);
    await user.save();
  }

  const nextBonusIn =
    lives >= MAX_BONUS ? null : Math.max(0, BONUS_INTERVAL - (now - lastBonus)); // in ms

  return {
    lives: user.lives,
    nextBonusIn: nextBonusIn ? Math.ceil(nextBonusIn / 1000) : null, // in seconds
  };
};

export const getLivesStatus = async (req, res) => {
  try {
    const livesData = await updateLives(req.user);
    return res.status(200).send({ data: livesData });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
};
