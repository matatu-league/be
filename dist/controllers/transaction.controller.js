"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTransactionDetails = exports.getTransactions = void 0;
const Transaction_1 = __importDefault(require("../models/Transaction"));
const getTransactions = async (req, res) => {
    try {
        const { userId } = req.params;
        const { limit = 10, page = 1, status } = req.query;
        const query = { user: userId };
        if (status)
            query.status = status;
        const transactions = await Transaction_1.default.find(query)
            .sort({ createdAt: -1 })
            .limit(parseInt(limit))
            .skip((parseInt(page) - 1) * parseInt(limit))
            .lean();
        const total = await Transaction_1.default.countDocuments(query);
        res.json({
            success: true,
            data: transactions,
            pagination: {
                total,
                page: parseInt(page),
                limit: parseInt(limit),
                totalPages: Math.ceil(total / parseInt(limit)),
            },
        });
    }
    catch (error) {
        console.error('Error fetching transactions:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch transactions',
        });
    }
};
exports.getTransactions = getTransactions;
const getTransactionDetails = async (req, res) => {
    try {
        const { transactionId } = req.params;
        const transaction = await Transaction_1.default.findOne({
            transactionId,
        }).populate('user', 'uid accountId username');
        if (!transaction) {
            return res.status(404).json({
                success: false,
                error: 'Transaction not found',
            });
        }
        res.json({
            success: true,
            data: transaction,
        });
    }
    catch (error) {
        console.error('Error fetching transaction:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch transaction',
        });
    }
};
exports.getTransactionDetails = getTransactionDetails;
