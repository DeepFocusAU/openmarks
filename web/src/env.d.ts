/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Fills in the website address on the Android app's sign-in page. */
  readonly VITE_SITE?: string;
}

/** True in the builds that keep everything on the phone: the Android app and the iPhone one. */
declare const PHONE: boolean;
/** True in the one that goes on an iPhone's Home Screen. */
declare const IPHONE: boolean;
