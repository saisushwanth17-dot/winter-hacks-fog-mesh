
/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        tactical: {
          background: "#101114",
          panel: "#191B20",
          border: "#292B30",
          danger: "#DC2626",
          warning: "#F59E0B",
          safe: "#16A34A",
        },
      },
    },
  },
  plugins: [],
};
