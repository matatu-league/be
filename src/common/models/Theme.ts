import mongoose, { InferSchemaType } from 'mongoose';

const themeSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true }, // e.g., 'blue_drago'
    name: { type: String, required: true }, // e.g., 'Blue Drago'
    price: { type: Number, required: true, default: 0 },
    isDefault: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true }, // Admin flag to hide themes
    // You can add assets here later, e.g.:
    // assetUrl: { type: String }
  },
  { timestamps: true }
);

// Default themes configuration (Moved from User.ts)
// We keep this here to seed the database initially
export const DEFAULT_THEMES_DATA = [
  { id: 'default', name: 'Default', price: 0, isDefault: true },
  { id: 'blue_basic', name: 'Blue Basic', price: 500 },
  { id: 'black_basic', name: 'Black Basic', price: 500 },
  { id: 'blue_drago', name: 'Blue Drago', price: 1000 },
  { id: 'red_drago', name: 'Red Drago', price: 1500 },
  { id: 'batman', name: 'Batman', price: 2000 },
];

export type ThemeType = InferSchemaType<typeof themeSchema>;

export default mongoose.model('Theme', themeSchema);