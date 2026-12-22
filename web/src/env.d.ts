/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Fills in the website address on the Android app's sign-in page. */
  readonly VITE_SITE?: string;
}

/** True in the build that goes inside the Android app. */
declare const PHONE: boolean;
