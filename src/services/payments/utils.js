const { sendSMS } = require("../sms/sms.service");
const { getSingleTransaction, createTransaction, getTransactionsByPhoneNumber, getTransactionById, updateTransactionByInternalRef } = require("../transactions/transaction.service");
const { ugx } = require("../utils");
const { updateBalance, markAsPaidDebtComplete } = require("../wallet/wallet.service");
const { DateTime } = require("luxon");
const db = require("../firebase/config");
const { sendPushNotification } = require("../utils/sendPushNotifications");
const User = db.collection("users");

exports.extractData = (text) => {
    // Note: SMS extraction relies on Phone Number because standard SMS does not contain UserIDs.
    // If this is the primary entry point, we still extract phone, but the deposit function 
    // will try to link via Transaction ID if it exists.
    if (text.match("Reason:")) {
        const amountRegex = /UGX (\d+(?:,\d{3})*(?:\.\d{2})?) from/;
        const companyNumberRegex = /\b256\d+\b/g;
        const transactionIdRegex = /ID: (\d+)/;
        
        const amountMatch = text.match(amountRegex);
        const phone = text.match(companyNumberRegex);
        const transId = text.match(transactionIdRegex);

        if (amountMatch && phone && transId) {
            const amount = Number(amountMatch[1].replace(/,/g, ''));
            // Ensuring +256 format for consistency, though we prefer UserID for lookup now
            const phoneNumber = `+${phone[1] ? phone[1] : phone[0]}`;
            const transactionId = transId[1];
            this.deposit({ amount, phoneNumber, transactionId })
        }
    }
    return null;
};

exports.getComputedPayDay = (payDay) => {
    const currentTimestamp = Date.now();
    const currentDate = new Date(currentTimestamp);
    currentDate.setDate(Number(payDay));
    if (currentDate.getTime() <= currentTimestamp) {
        currentDate.setMonth(currentDate.getMonth() + 1);
    }
    const today = DateTime.local();
    const fiveDaysLater = today.plus({ days: 5 });
    return currentDate.getTime() || fiveDaysLater.toMillis()
}

// Updated to support userId lookup
exports.deposit = async ({ phoneNumber, amount, transactionId, userId }) => {
    // We prioritize userId if available, otherwise we might rely on phone (legacy flow)
    if (phoneNumber || userId) {
        try {
            // 1. Check if transaction already exists locally to avoid duplicates
            const transactionExists = await getSingleTransaction(transactionId);
            if (transactionExists) return console.log("trans exists");

            // 2. Try to find the user. 
            // If userId is passed, use it. If not, try to resolve it via phone (fallback)
            let userDocRef;
            let user = null;
            let resolvedUserId = userId;

            if (resolvedUserId) {
                userDocRef = User.doc(resolvedUserId);
                user = await (await userDocRef.get()).data();
            } else if (phoneNumber) {
                // FALLBACK: If we only have phone (e.g. direct SMS), we try to find by phone
                // Note: ideally we want to avoid this to prevent mismatch, but needed for raw SMS
                // If your Firestore uses UID as keys, you might need a query here instead of .doc(phoneNumber)
                // Assuming legacy structure for fallback:
                userDocRef = User.doc(phoneNumber); 
                user = await (await userDocRef.get()).data();
                if (user) resolvedUserId = user.uid || phoneNumber; // Attempt to capture ID
            }

            await createTransaction({
                phoneNumber, // Keep for record
                userID: resolvedUserId, // Link to specific user ID
                amount: Number(amount),
                transactionId,
                status: "COMPLETE",
                type: "DEPOSIT",
                createdAt: Date.now(),
            });

            if (user) {
                console.log("user found via", resolvedUserId ? "ID" : "Phone");
                
                // Balance is updated using the resolved ID (or phone if ID missing)
                await updateBalance({
                    phoneNumber: resolvedUserId || phoneNumber, // Prefer ID for wallet logic
                    amount: Number(amount),
                    getFuel: true,
                    repay: true,
                });

                console.log("balance updated");
                const userBalance = Number(user.balance);
                const paymentAmount = Number(amount);
                let message = "";

                if (userBalance < 0) {
                    if (paymentAmount + userBalance >= 0) {
                        message = `Congratulations! You have settled all your pending UGX ${ugx(-userBalance)} debt your Bal is UGX ${ugx(paymentAmount + userBalance)}`;
                        await markAsPaidDebtComplete(resolvedUserId || phoneNumber);
                    } else if (paymentAmount + userBalance < 0) {
                        message = `Approved! Partial Payment of UGX ${ugx(paymentAmount)} complete. Bal UGX ${ugx(paymentAmount + userBalance)} due: ${user.dueDate ? DateTime.fromMillis(user.dueDate).toFormat("MMM d, yyyy HH:mm") : ""}`;
                    }
                } else {
                    message = `Received!! UGX ${ugx(paymentAmount)} on your YOBO Account. Bal UGX ${ugx(paymentAmount + userBalance)}\nDate: ${DateTime.now().toFormat("MMM d, yyyy HH:mm")}`;
                }
                
                // Send Push Notification (Replaces SMS)
                if (user.fcmtoken) {
                    sendPushNotification(user.fcmtoken, {
                        notification: {
                            title: 'SUCCESS',
                            body: message,
                        }, 
                        data: { status: 'COMPLETE', subtitle: 'Deposit', transactionId },
                    });
                }
            } else {
                // Handle unallocated payments
                const transaction = await getTransactionsByPhoneNumber(transactionId);
                if (transaction) return console.log("user paid already");
                
                // Logic for account creation/orphan payments removed as we cannot send Push Notification to unknown users
                console.log("Payment received but user not found. No notification sent.");
            }
        } catch (error) {
            console.log("Error==", error.message);
            throw error
        }
    }
};

exports.depositApi = async ({ amount, infoMessage, transactionId, provider }) => {
    try {
        // 1. Get the transaction record
        const transaction = await getTransactionById(transactionId);
        
        if (!transaction) {
            console.log("Transaction not found for ID:", transactionId);
            return;
        }

        // 2. CRITICAL CHANGE: Use userID from the transaction to find the User
        // Do not use transaction.phoneNumber to find the user document
        const userId = transaction.userID; 
        
        if (!userId) {
            console.log("No UserID attached to this transaction. Cannot match user safely.");
            return; 
        }

        const user = await (await User.doc(userId).get()).data();

        await updateTransactionByInternalRef(
            transactionId,
            {
                status: "COMPLETE",
                provider,
                message: infoMessage
            }
        );

        if (user) {
            console.log("user found via ID:", userId);
            
            // 3. Update Balance using the User ID
            await updateBalance({
                phoneNumber: userId, // Assuming wallet service accepts ID now, or maps internally
                amount: Number(amount),
                getFuel: true,
                repay: true,
            });

            console.log("balance updated");
            const userBalance = Number(user.balance);
            const paymentAmount = Number(amount);
            let message = "";

            if (userBalance < 0) {
                if (paymentAmount + userBalance >= 0) {
                    message = `Congratulations! You have settled all your pending UGX ${ugx(-userBalance)} debt your Bal is UGX ${ugx(paymentAmount + userBalance)}`;
                    await markAsPaidDebtComplete(userId);
                } else if (paymentAmount + userBalance < 0) {
                    message = `Approved! Partial Payment of UGX ${ugx(paymentAmount)} complete. Bal UGX ${ugx(paymentAmount + userBalance)} due: ${user.dueDate ? DateTime.fromMillis(user.dueDate).toFormat("MMM d, yyyy HH:mm") : ""}`;
                }
            } else {
                message = `Received!! UGX ${ugx(paymentAmount)} on your YOBO Account. Bal UGX ${ugx(paymentAmount + userBalance)}\nDate: ${DateTime.now().toFormat("MMM d, yyyy HH:mm")}`;
            }

            // Send Push Notification
            if (user.fcmtoken) {
                sendPushNotification(user.fcmtoken, {
                    notification: {
                        title: 'SUCCESS',
                        body: message,
                    }, 
                    data: { status: 'COMPLETE', subtitle: 'Deposit', provider, transactionId },
                });
            }
            
            // SMS sending removed

        } else {
            console.log("User not found for ID:", userId);
            // Handle orphan transactions logic here if needed
        }
    } catch (error) {
        console.log("Error==", error.message);
    }
};

exports.depositFailed = async ({ internal_reference, message, provider }) => {
    console.log(internal_reference, message, provider)
    if (provider) {
        try {
            const transaction = await getTransactionById(internal_reference);
            if (!transaction) return null;

            // Updated to use userID for lookup
            const userId = transaction.userID;
            if (!userId) return null;

            const user = await (await User.doc(userId).get()).data();

            await updateTransactionByInternalRef(
                internal_reference,
                { status: 'FAILED', provider, message }
            );

            if (user && user.fcmtoken) {
                sendPushNotification(user.fcmtoken, {
                    notification: {
                        title: 'Payment Failed!',
                        body: 'We are unable to process your payment at this time. Please try again.',
                    }, 
                    data: { status: 'FAILED', subtitle: 'Deposit', provider, transactionId: internal_reference },
                });
            }
        } catch (error) {
            console.log('depositFailed', error.message)
        }
    }
}