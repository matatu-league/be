"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// create a separate script called drop-db.js
const mongoose_1 = __importDefault(require("mongoose"));
async function dropDB() {
    await mongoose_1.default.connect('mongodb://localhost:27017/matatu');
    await mongoose_1.default.connection.db.dropDatabase();
    console.log('Database dropped');
    process.exit(0);
}
dropDB().catch(console.error);
