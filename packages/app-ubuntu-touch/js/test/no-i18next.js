// In place of i18next and react-i18next, which core's index brings along for
// the other apps. This app does not use them, and Qt's engine cannot read
// i18next: it refuses a method that declares a variable of its own name.
const nothing = { use: () => nothing, init: () => nothing };
export const initReactI18next = nothing;
export default nothing;
