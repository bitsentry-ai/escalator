import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import {
  escalatorNamespace,
  escalatorResources,
} from "@bitsentry-escalator/features/locales";
const STORAGE_KEY = "escalator.language";
export const languages: Record<keyof typeof escalatorResources, string> = {
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "en-AU": "English (Australia)",
  "fr-FR": "Français",
  "zh-CN": "简体中文",
  "id-ID": "Bahasa Indonesia",
};
const stored = localStorage.getItem(STORAGE_KEY);
i18n.on("languageChanged", (language) => {
  document.documentElement.lang = language;
  localStorage.setItem(STORAGE_KEY, language);
});
export const i18nReady = i18n.use(initReactI18next).init({
  resources: escalatorResources,
  lng: stored && stored in languages ? stored : "en-US",
  fallbackLng: "en-US",
  ns: [escalatorNamespace],
  defaultNS: escalatorNamespace,
  interpolation: { escapeValue: false },
});
