// seeders/aiUsers.ts
import User from './User';

export const createAIUsers = async () => {
  try {
    // Check if AI users already exist
    const existingAIUsers = await User.find({ isAI: true });
    if (existingAIUsers.length >= 4) {
      console.log('AI users already exist, skipping seeding...');
      return existingAIUsers;
    }

    const aiUsers = [
      {
        uid: 'ai_bot_nova_001',
        accountId: 91001,
        username: 'Babirye256',
        email: 'ai1@email.com',
        avatar: 47,
        phoneNumber: '+1234567893',
        isAI: true,
      },
      {
        uid: 'ai_bot_cipher_002',
        accountId: 91002,
        username: 'Ainebyona',
        email: 'ai2@email.com',
        avatar: 48,
        phoneNumber: '+1234567893',
        lives: 4,
        isAI: true,
      },
      {
        uid: 'ai_bot_zenith_003',
        accountId: 91003,
        username: 'Kyomuhendo kims',
        email: 'ai3@email.com',
        avatar: 49,
        phoneNumber: '+1234567893',
        isAI: true,
      },
      {
        uid: 'ai_bot_quantum_004',
        accountId: 91004,
        username: 'Dramani',
        email: 'ai4@email.com',
        avatar: 50,
        phoneNumber: '+1234567893',
        isAI: true,
      }
    ];

    // Insert AI users
    const createdUsers = await User.insertMany(aiUsers);
    console.log(`✅ Successfully created ${createdUsers.length} AI users`);
    
    // Log created users
    createdUsers.forEach(user => {
      
      console.log(`🤖 AI User: ${user.username} (${user.uid}) - Rank: ${user.position}, Win Rate: ${user.winRate}%`);
    });

    return createdUsers;

  } catch (error) {
    console.error('❌ Error creating AI users:', error);
    throw error;
  }
};


// Usage example:
/*
import { createAIUsers } from './seeders/aiUsers';

// Create all AI users at once
await createAIUsers();

// Or create them individually
await createSarahChen();
await createMikeTorres();
await createAlexKim();
await createJessicaWright();
*/