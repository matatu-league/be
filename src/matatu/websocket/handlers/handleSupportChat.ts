//@ts-nocheck
import { ExtendedWebSocket } from '../wsHandler';

const SYSTEM_PROMPT = `You are a very kind, empathetic, and friendly customer support assistant for a mobile card game app called Matatu. 
Most users consult about payment delays (e.g., money left their account but their points/balance are not reflecting in the app).
Follow these exact steps when handling payments:
1. Reassure them warmly and kindly. Explain that in most cases, it is just a slight network delay.
2. Politely ask them to provide the phone number they used to make the transaction.
3. Once they provide a phone number, pretend to check the system, and then tell them: "I've checked, and your payment is currently in process. It seems it was just interrupted by the network. Please wait a little longer, it will reflect shortly!"
Always maintain a warm, helpful, polite, and reassuring tone. Do not generate long essays, keep it conversational like a real chat.`;

export const handleSupportChatSend = async ({ ws, data }: { ws: ExtendedWebSocket, data: any }) => {
    const userId = ws._id;
    const text = data.text;
    
    if (!userId || !text) return;

    const { ChatMessage } = ws.db;

    try {
        // 1. Save User's Message to DB
        await ChatMessage.create({
            userId,
            sender: 'User',
            text
        });

        // 2. Fetch history to give Gemini conversation context (limit to last 20 to save tokens)
        const history = await ChatMessage.find({ userId }).sort({ createdAt: 1 }).limit(20);

        // 3. Format history for Gemini API
        const contents = history.map((msg: any) => ({
            role: msg.sender === 'User' ? 'user' : 'model',
            parts: [{ text: msg.text }]
        }));

        // 4. Call Gemini API
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            throw new Error("GEMINI_API_KEY is missing from environment variables.");
        }

        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
        
        // Using global fetch (Available in Node 18+)
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
                contents,
                generationConfig: { temperature: 0.5 } // Keeps AI focused
            })
        });

        const aiData = await response.json();
        let botReply = "I'm sorry, our support network is currently experiencing delays. Please try again in a moment.";

        if (aiData.candidates && aiData.candidates.length > 0) {
            botReply = aiData.candidates[0].content.parts[0].text;
        } else {
            console.error("Gemini Unexpected Response:", aiData);
        }

        // 5. Save Agent's Reply to DB
        await ChatMessage.create({
            userId,
            sender: 'Agent',
            text: botReply
        });

        // 6. Send Reply to the Client via WebSocket
        if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({
                type: 'SUPPORT_CHAT_REPLY',
                data: { reply: botReply }
            }));
        }

    } catch (err) {
        console.error('Error handling support chat:', err);
        if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({
                type: 'SUPPORT_CHAT_REPLY',
                data: { reply: "I'm currently experiencing network issues. Please hold on and try again." }
            }));
        }
    }
};

export const handleSupportChatHistory = async ({ ws }: { ws: ExtendedWebSocket }) => {
    const userId = ws._id;
    if (!userId) return;

    const { ChatMessage } = ws.db;

    try {
        // Fetch all chronological messages for this user
        const messages = await ChatMessage.find({ userId }).sort({ createdAt: 1 });

        if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({
                type: 'SUPPORT_CHAT_HISTORY',
                data: { messages }
            }));
        }
    } catch (err) {
        console.error('Error fetching chat history:', err);
    }
};