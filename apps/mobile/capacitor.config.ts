import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "dev.chatanytime.mobile",
  appName: "ChatAnyTime",
  webDir: "dist",
  server: {
    androidScheme: "http",
    cleartext: true
  },
  plugins: {
    Keyboard: {
      resize: "body"
    }
  }
};

export default config;
