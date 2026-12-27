const labels = {
  start: "Open dashboard",
  services: "Manage services",
  online: "View online services",
  offline: "View offline services",
  add: "Add services",
  check: "Check active services",
  stats: "View statistics",
  history: "View incident history",
  settings: "Manage settings",
  help: "View instructions",
  cancel: "Return to dashboard",
};
const alphabet = Array.from("ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡxʏᴢ");
export const small = (s: string) =>
  s.replace(/[a-z]/gi, (c) => alphabet[c.toLowerCase().charCodeAt(0) - 97]);
export const heading = (label: string) =>
  label.charAt(0).toUpperCase() + small(label.slice(1));
export const commands = Object.entries(labels).map(([command, label]) => ({
  command,
  description: heading(label),
}));
export const chatScope = (id: string) => ({
  type: "chat",
  chat_id: Number(id),
});
export const menu = (id: string) => ({ scope: chatScope(id), commands });
export const globalScopes = [
  "default",
  "all_private_chats",
  "all_group_chats",
  "all_chat_administrators",
];
