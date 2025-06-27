"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const user_routes_1 = __importDefault(require("./user.routes"));
const payment_routes_1 = __importDefault(require("./payment.routes"));
const transaction_routes_1 = __importDefault(require("./transaction.routes"));
const bonus_routes_1 = __importDefault(require("./bonus.routes"));
const prizes_routes_1 = __importDefault(require("./prizes.routes"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
router.use('/users', user_routes_1.default);
router.use('/payments', payment_routes_1.default);
router.use('/transactions', auth_1.verifyToken, transaction_routes_1.default);
router.use('/bonus', auth_1.verifyToken, bonus_routes_1.default);
router.use('/prizes', prizes_routes_1.default);
exports.default = router;
