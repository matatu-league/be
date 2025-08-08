import { CardType, GameState, MaximizationResult, ActionCardType, Suit, SkipComboAnalysis, OpponentModel, GamePhase } from '../types';
import { getNextAction } from '../../../rules/rules';
import { isSkipCard, isControlCard, isNormalCard, isMasterCard, isCuttingCard } from './cardUtils';
import { chooseBestSuit, selectBestCard } from './cardEvaluation';
import { getPlayableCards } from './decisionLogic';
import { buildEnhancedOpponentModel, analyzeGamePhase } from './gameAnalysis';

// Helper function to get the current AI bot's ID from the game state
const getCurrentAIBotId = (gameState: GameState): string => {
  // Look for any player ID that matches the ai_bot_* pattern
  const aiBotId = Object.keys(gameState.players || {}).find(playerId => 
    playerId.match(/^ai_bot_.*/)
  );
  
  // Fallback to a default if none found (shouldn't happen in normal gameplay)
  return aiBotId || 'ai_bot_1';
};

export const findOptimalPlaySequence = (
    initialHand: CardType[],
    gameState: GameState,
    currentCard: CardType
  ): MaximizationResult => {
    const actions: ActionCardType[] = [];
    let currentHand = [...initialHand];
    let currentTopCard = currentCard;
    let usedSkipCombo = false;
    let newSuit: Suit | undefined;
    let totalCardsPlayed = 0;
    let deckCopy = [...gameState.deck];
    
    // Get the current AI bot ID dynamically
    const currentAIBotId = getCurrentAIBotId(gameState);
  
    let continuePlaying = true;
    const maxIterations = currentHand.length + deckCopy.length;
    let iterations = 0;
  
    while (continuePlaying && iterations < maxIterations) {
      iterations++;
      let playedThisIteration = false;
  
      const currentPlayableCards = getPlayableCards(currentHand, {
        ...gameState,
        currentCard: currentTopCard,
        chosenSuit: gameState.chosenSuit,
      });
  
      if (currentPlayableCards.length > 0) {
        const skipCards = currentPlayableCards.filter(isSkipCard);
        const normalCards = currentPlayableCards.filter(isNormalCard);
        const gamePhase = analyzeGamePhase(gameState);
        let cardToPlay: CardType | undefined;
  
        // FIXED LOGIC: Skip cards can be played if:
        // 1. They can completely finish the game (hand size = skip cards count), OR
        // 2. There's a valid non-skip follow-up card available, OR
        // 3. We can potentially draw cards to continue the sequence
        if (skipCards.length > 0) {
          const canFinishWithSkipsOnly = currentHand.length === skipCards.length;
          
          if (canFinishWithSkipsOnly) {
            // Can play all skip cards to finish the game
            cardToPlay = skipCards[0];
          } else {
            // Check if we have a valid non-skip follow-up after playing all matching skips
            const firstSkipValue = skipCards[0].v;
            const allMatchingSkips = skipCards.filter(card => card.v === firstSkipValue);
            const handAfterAllSkips = currentHand.filter(card => 
              !allMatchingSkips.some(skip => skip.v === card.v && skip.s === card.s)
            );
            
            // Check for valid follow-up cards (non-skip cards that can be played)
            const hasValidFollowUp = handAfterAllSkips.some(card => 
              !isSkipCard(card) && // Must be non-skip
              (allMatchingSkips.some(skip => card.s === skip.s) || // Same suit as skip
               card.v === firstSkipValue || // Same value as skip
               isControlCard(card) || // Control cards can usually be played
               ['R', 'B'].includes(card.s)) // Jokers
            );
            
            // Check if we can potentially draw to continue sequence
            const canPotentiallyDraw = deckCopy.length > 0;
            
            // Play skip if we have valid follow-up OR can potentially draw to continue
            if (hasValidFollowUp || canPotentiallyDraw) {
              const opponentModel = buildEnhancedOpponentModel(gameState, currentAIBotId, gamePhase);
              const skipAnalyses = skipCards
                .map(card => analyzeSkipCombo(card, currentHand, gameState, gamePhase, opponentModel))
                .sort((a, b) => b.comboScore - a.comboScore);

              const bestSkipAnalysis = skipAnalyses[0];
              if (bestSkipAnalysis && (bestSkipAnalysis.canFinishWithSkipsOnly || bestSkipAnalysis.hasFollowUpCard || canPotentiallyDraw)) {
                cardToPlay = bestSkipAnalysis.allMatchingSkips[0];
              }
            }
          }
        }
  
        // If no skip card was selected, choose from other options
        if (!cardToPlay) {
          // Prioritize normal cards when available
          if (normalCards.length > 0) {
            if (gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') {
              cardToPlay = normalCards.sort((a, b) => a.v - b.v)[0]; // Play lowest-value normal card
            } else {
              cardToPlay = normalCards.sort((a, b) => b.v - a.v)[0]; // Play highest-value normal card
            }
          } else if (currentPlayableCards.length > 0) {
            // Fallback to any playable card
            cardToPlay = currentPlayableCards[0];
          }
        }
  
        const canPlay = cardToPlay && getNextAction({
          prevCard: currentTopCard,
          playedCard: cardToPlay,
          isPenaltyActive: false,
          selectedSuit: gameState.chosenSuit,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0,
        }).valid;
  
        if (canPlay && cardToPlay) {
          actions.push({
            type: 'PLAY',
            v: cardToPlay.v,
            s: cardToPlay.s,
          });
  
          totalCardsPlayed++;
          currentHand = currentHand.filter(c => c !== cardToPlay);
          currentTopCard = cardToPlay;
          playedThisIteration = true;
  
          if (isSkipCard(cardToPlay)) {
            usedSkipCombo = true;
          }
  
          const result = getNextAction({
            prevCard: currentTopCard,
            playedCard: cardToPlay,
            isPenaltyActive: false,
            selectedSuit: gameState.chosenSuit,
            currentPenaltyCount: 0,
            nextPlayerPenaltyCount: 0,
          });
  
          if (result.allowSuitChoice && currentHand.length > 0) {
            newSuit = chooseBestSuit(
              currentHand,
              cardToPlay,
              gameState,
              buildEnhancedOpponentModel(gameState, currentAIBotId, gamePhase)
            );
          }
        }
      }
  
      // Enhanced draw logic - supports skip chaining and sequence continuation
      if (!playedThisIteration && deckCopy.length > 0 && currentHand.length > 0) {
        const drawnCard = deckCopy.pop()!;
        actions.push({
          type: 'DRAW',
          v: drawnCard.v,
          s: drawnCard.s,
        });
        currentHand.push(drawnCard);
  
        const canPlayDrawn = getNextAction({
          prevCard: currentTopCard,
          playedCard: drawnCard,
          isPenaltyActive: false,
          selectedSuit: gameState.chosenSuit,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0,
        }).valid;
  
        if (canPlayDrawn) {
          let shouldPlayDrawnCard = false;
          
          if (isSkipCard(drawnCard)) {
            // Check if we can extend a skip combo or if we have/can get follow-up
            const skipCards = currentHand.filter(isSkipCard);
            const matchingSkips = skipCards.filter(card => card.v === drawnCard.v);
            
            if (matchingSkips.length > 0) {
              // We can extend the skip combo
              const handAfterAllMatchingSkips = currentHand.filter(card => 
                !(card.v === drawnCard.v && isSkipCard(card))
              );
              
              // Check if we can finish with skips only or have valid follow-up
              const canFinishWithSkipsOnly = handAfterAllMatchingSkips.length === 0;
              const hasValidFollowUp = handAfterAllMatchingSkips.some(card => 
                !isSkipCard(card) && // Must be non-skip
                (card.s === drawnCard.s || // Same suit
                 card.v === drawnCard.v || // Same value
                 isControlCard(card) || // Control cards
                 ['R', 'B'].includes(card.s)) // Jokers
              );
              
              // Can potentially draw more to continue sequence
              const canPotentiallyDrawMore = deckCopy.length > 0;
              
              shouldPlayDrawnCard = canFinishWithSkipsOnly || hasValidFollowUp || canPotentiallyDrawMore;
            }
          } else {
            // Non-skip card - can be played as follow-up after skips
            shouldPlayDrawnCard = true;
          }
          
          if (shouldPlayDrawnCard) {
            actions.push({
              type: 'PLAY',
              v: drawnCard.v,
              s: drawnCard.s,
            });
            totalCardsPlayed++;
            currentHand = currentHand.filter(c => c !== drawnCard);
            currentTopCard = drawnCard;
            playedThisIteration = true;
            
            if (isSkipCard(drawnCard)) {
              usedSkipCombo = true;
            }
          }
        }
      }
  
      if (!playedThisIteration || currentHand.length === 0) {
        continuePlaying = false;
      }
    }
  
    return {
      actions,
      totalCardsPlayed,
      finalHandSize: currentHand.length,
      usedSkipCombo,
      newSuit,
    };
  };

export const exploreSkipCombo = (
  initialSkip: CardType,
  hand: CardType[],
  gameState: GameState,
  currentCard: CardType,
  maxDepth: number
): MaximizationResult => {
  const actions: ActionCardType[] = [];
  let currentHand = [...hand];
  let currentTopCard = currentCard;
  let newSuit: Suit | undefined;
  let deckCopy = [...gameState.deck];
  
  // Get the current AI bot ID dynamically
  const currentAIBotId = getCurrentAIBotId(gameState);
  
  // Play all matching skip cards from hand first
  const allMatchingSkips = currentHand.filter(card => 
    card.v === initialSkip.v && isSkipCard(card)
  );
  
  for (const skipCard of allMatchingSkips) {
    actions.push({
      type: 'PLAY',
      v: skipCard.v,
      s: skipCard.s
    });
    
    currentHand = currentHand.filter(c => c !== skipCard);
    currentTopCard = skipCard;
  }
  
  // Continue exploring for more cards to play
  let continuePlaying = true;
  let drawAttempts = 0;
  const maxDrawAttempts = Math.min(maxDepth, deckCopy.length);
  
  while (continuePlaying && drawAttempts < maxDrawAttempts) {
    const playableFromHand = getPlayableCards(currentHand, { 
      ...gameState, 
      currentCard: currentTopCard 
    });
    
    if (playableFromHand.length > 0) {
      const cardToPlay = selectBestCard(playableFromHand, currentHand, gameState);
      
      actions.push({
        type: 'PLAY',
        v: cardToPlay.v,
        s: cardToPlay.s
      });
      
      currentHand = currentHand.filter(c => c !== cardToPlay);
      currentTopCard = cardToPlay;
      
      const result = getNextAction({
        prevCard: currentCard,
        playedCard: cardToPlay,
        isPenaltyActive: false,
        selectedSuit: gameState.chosenSuit,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
      
      if (result.allowSuitChoice) {
        newSuit = chooseBestSuit(currentHand, cardToPlay, gameState, 
          buildEnhancedOpponentModel(gameState, currentAIBotId, analyzeGamePhase(gameState)));
      }
      
      if (currentHand.length === 0) {
        break;
      }
    } else if (deckCopy.length > 0) {
      const drawnCard = deckCopy.pop()!;
      
      actions.push({
        type: 'DRAW',
        v: drawnCard.v,
        s: drawnCard.s
      });
      
      currentHand.push(drawnCard);
      drawAttempts++;
      
      const canPlayDrawn = getNextAction({
        prevCard: currentTopCard,
        playedCard: drawnCard,
        isPenaltyActive: false,
        selectedSuit: gameState.chosenSuit,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      }).valid;
      
      if (canPlayDrawn) {
        if (isSkipCard(drawnCard) && drawnCard.v === initialSkip.v) {
          actions.push({
            type: 'PLAY',
            v: drawnCard.v,
            s: drawnCard.s
          });
          
          currentHand = currentHand.filter(c => c !== drawnCard);
          currentTopCard = drawnCard;
          
          continue;
        }
      }
    } else {
      continuePlaying = false;
    }
  }
  
  return {
    actions,
    totalCardsPlayed: actions.filter(a => a.type === 'PLAY').length,
    finalHandSize: currentHand.length,
    usedSkipCombo: true,
    newSuit
  };
};

export const exploreSinglePlay = (
  card: CardType,
  hand: CardType[],
  gameState: GameState,
  currentCard: CardType,
  maxDepth: number
): MaximizationResult => {
  const actions: ActionCardType[] = [];
  
  actions.push({
    type: 'PLAY',
    v: card.v,
    s: card.s
  });
  
  const remainingHand = hand.filter(c => c !== card);
  
  return {
    actions,
    totalCardsPlayed: 1,
    finalHandSize: remainingHand.length,
    usedSkipCombo: false
  };
};

export const analyzeSkipCombo = (
  skipCard: CardType,
  aiHand: CardType[],
  gameState: GameState,
  gamePhase: GamePhase,
  opponentModel: OpponentModel
): SkipComboAnalysis => {
  const allMatchingSkips = aiHand.filter(card => 
    card.v === skipCard.v && isSkipCard(card)
  );
  
  const afterAllSkipsHand = aiHand.filter(card => 
    !allMatchingSkips.some(skip => skip.v === card.v && skip.s === card.s)
  );
  
  const followUpCards = afterAllSkipsHand.filter(card => 
    !isSkipCard(card) &&
    (allMatchingSkips.some(skip => card.s === skip.s) || 
     card.v === skipCard.v ||
     isControlCard(card) ||
     ['R', 'B'].includes(card.s))
  );
  
  const potentialDrawPlays = gameState.deck.filter(deckCard => 
    deckCard.v === skipCard.v && isSkipCard(deckCard)
  );
  
  const hasFollowUpCard = followUpCards.length > 0;
  
  let comboScore = allMatchingSkips.length * 100;
  
  if (followUpCards.some(isMasterCard)) {
    comboScore += 100;
  }
  
  if (followUpCards.length > 0) {
    comboScore += 100;
  }
  
  if (followUpCards.some(isCuttingCard) && afterAllSkipsHand.length <= 4) {
    comboScore += 100;
  }
  
  const canFinishWithSkipsOnly = afterAllSkipsHand.length === 0;
  
  if (canFinishWithSkipsOnly) {
    comboScore += 1000;
  }
  
  if (gamePhase.phase === 'ENDGAME' && hasFollowUpCard && afterAllSkipsHand.length <= 3) {
    comboScore += 50;
  }
  
  // MODIFIED: Less harsh penalty, allow drawing to potentially continue sequence
  if (!hasFollowUpCard && !canFinishWithSkipsOnly) {
    // Only penalize if we can't potentially draw to continue
    if (gameState.deck.length === 0) {
      comboScore -= 500; // Heavy penalty only if no drawing possible
    } else {
      comboScore -= 100; // Light penalty if drawing is possible
    }
  }
  
  comboScore = Math.min(comboScore, 1500);
  
  const canPlayAbility = followUpCards.some(isMasterCard) || allMatchingSkips.some(skip => ['R', 'B'].includes(skip.s));
  
  let bestSuitChoice: Suit | undefined;
  if (canPlayAbility) {
    bestSuitChoice = chooseBestSuitForCombo(afterAllSkipsHand, gameState, opponentModel);
  }
  
  const shouldDraw = gameState.deck.length > 0 && 
    !canFinishWithSkipsOnly && 
    (potentialDrawPlays.length > 0 || followUpCards.length > 0 || gameState.deck.length > 3);
  
  const drawAfterSkipChance = shouldDraw ? 0.75 : 0;
  
  if (shouldDraw) {
    if (gameState.deck.length < 5) {
      comboScore -= 50;
    } else if (opponentModel.aboutToWin) {
      comboScore -= 100;
    } else {
      comboScore += drawAfterSkipChance * 100;
    }
  }
  
  const extendComboDraw = shouldDraw && potentialDrawPlays.length > 0;
  
  const maxPossiblePlays = allMatchingSkips.length + potentialDrawPlays.length + 
    (hasFollowUpCard ? 1 : 0);
  
  const sortedSkips = [...allMatchingSkips].sort((a, b) => {
    const aEnablesFollowUp = followUpCards.some(f => 
      f.s === a.s || 
      (f.v === a.v && f.v !== 8 && f.v !== 11) || 
      ['R', 'B'].includes(f.s)
    );
    const bEnablesFollowUp = followUpCards.some(f => 
      f.s === b.s || 
      (f.v === b.v && f.v !== 8 && f.v !== 11) ||
      ['R', 'B'].includes(f.s)
    );
    
    if (aEnablesFollowUp && !bEnablesFollowUp) return 1;
    if (!aEnablesFollowUp && bEnablesFollowUp) return -1;
    
    const suitOrder: Suit[] = ['S', 'C', 'D', 'H'];
    return suitOrder.indexOf(a.s) - suitOrder.indexOf(b.s);
  });
  
  return {
    hasFollowUpCard,
    followUpCards,
    comboScore,
    canPlayAbility,
    bestSuitChoice,
    shouldDraw,
    drawAfterSkipChance,
    allMatchingSkips: sortedSkips,
    extendComboDraw,
    maxPossiblePlays,
    potentialDrawPlays,
    canFinishWithSkipsOnly
  };
};

export const chooseBestSuitForCombo = (
  hand: CardType[],
  gameState: GameState,
  opponentModel: OpponentModel
): Suit => {
  const suitCounts = { H: 0, D: 0, S: 0, C: 0 };
  const suitStrengths = { H: 0, D: 0, S: 0, C: 0 };
  
  hand.forEach((card) => {
    if (['H', 'D', 'S', 'C'].includes(card.s)) {
      const suit = card.s as keyof typeof suitCounts;
      suitCounts[suit]++;
      suitStrengths[suit] += isControlCard(card) ? 5 : 1;
    }
  });
  
  const suitScores = Object.entries(suitCounts).map(([suit, count]) => ({
    suit: suit as Suit,
    score: count * 3 + suitStrengths[suit as keyof typeof suitStrengths],
  }));
  
  suitScores.forEach(entry => {
    if (opponentModel.exhaustedSuits.includes(entry.suit)) {
      entry.score += 5;
    }
  });
  
  suitScores.sort((a, b) => b.score - a.score);
  return suitScores[0].suit;
};