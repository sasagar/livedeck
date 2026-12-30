declare module '@strudel/core';
declare module '@strudel/mini';
declare module '@strudel/webaudio';
declare module '*.html' { const page: import('bun').HTMLBundle; export default page }
