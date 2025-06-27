"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const accountCounterSchema = new mongoose_1.default.Schema({
    lastAccountId: { type: Number, default: 2000 },
});
exports.default = mongoose_1.default.model('AccountCounter', accountCounterSchema);
