"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const payment_controller_1 = require("../controllers/payment.controller");
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
router.post('/deposit', auth_1.verifyToken, payment_controller_1.processDeposit);
router.post('/withdraw', auth_1.verifyToken, payment_controller_1.withdrawMoney);
router.post('/webhook', payment_controller_1.handlePaymentWebhook);
exports.default = router;
