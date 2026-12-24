import type { Detail, MarkDocument } from "../../shared/types.ts";

/** What a target turned out to be. Blank until someone has looked. */
export const OUTCOMES = ["", "wreck", "reef", "rock", "nothing"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OUTCOME_NAMES: Record<Outcome, string> = { "": "Not checked", wreck: "Wreck", reef: "Reef", rock: "Rock", nothing: "Nothing there" };
/** From 0 to 4. */
export const RANKINGS = ["No ranking", "Low", "Medium", "High", "Very high"] as const;

export interface TargetFields {
  name: string;
  lat: number;
  lng: number;
  /** Metres below the surface. */
  depth: number | null;
  /** The main category, and its group and kind if it has them. */
  categoryId: number | null;
  groupId: number | null;
  kindId: number | null;
  surveyId: number | null;
  /** Whose it was, or where it came from. */
  source: string;
  ranking: number;
  outcome: Outcome;
  /** Someone has made sure it isn't a wreck. */
  notWreck: boolean;
  description: string;
  notes: string;
  links: string[];
  extra: Detail[];
}
/** How a target was when it first arrived. Never changed. */
export interface First { name?: string; lat?: number; lng?: number; depth?: number; category?: string; source?: string; ranking?: number; file?: string; folder?: string }
export interface Target extends TargetFields {
  id: number;
  first: First;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  photoIds: number[];
  documents: MarkDocument[];
  publishedAt: string | null;
}
export const BLANK: Omit<TargetFields, "name" | "lat" | "lng"> = { depth: null, categoryId: null, groupId: null, kindId: null, surveyId: null, source: "", ranking: 0, outcome: "", notWreck: false, description: "", notes: "", links: [], extra: [] };

export interface Category {
  id: number;
  parentId: number | null;
  /** 1 is a main category, 2 a group in it and 3 a kind. */
  level: 1 | 2 | 3;
  name: string;
  color: string | null;
  position: number;
  /** Whether targets are grouped by this category's own list, or by their source. */
  second: "own" | "source";
  /** And then by its own list, or by their ranking. */
  third: "own" | "ranking";
}
export const TECHNOLOGIES = ["multibeam", "side scan", "magnetometer", "single beam", "lidar", "satellite", "sub-bottom", "diver", "other"] as const;
export type Technology = (typeof TECHNOLOGIES)[number];
export type Ring = [number, number][];
export interface SurveyFields {
  name: string;
  area: string;
  person: string;
  organisation: string;
  vessel: string;
  technology: Technology;
  surveyedFrom: string | null;
  surveyedTo: string | null;
  description: string;
  notes: string;
  color: string | null;
  details: Detail[];
  links: string[];
  /** Drawn by hand. When it's null, the outline of the survey's data is shown. */
  boundary: Ring[] | null;
}
export interface Survey extends SurveyFields {
  id: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  photoIds: number[];
  documents: MarkDocument[];
}
/** How a data set is coloured, for everyone. Left out, it follows the data. */
export interface Look { palette?: string; range?: [number, number] }
