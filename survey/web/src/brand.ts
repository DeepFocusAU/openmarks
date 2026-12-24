import { brand } from "../../../web/src/brand.ts";

/** Loaded before any screen is, so that they all use this app's name. */
Object.assign(brand, {
  name: "OpenSurvey", invite: "OpenSurvey, a database of underwater surveys and the targets found in them", thing: "target", copying: "Copying the database…", example: "survey.example.com", scheme: "opensurvey", package: "au.opensurvey",
} satisfies typeof brand);
