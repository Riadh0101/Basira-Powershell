'use strict';
// background, foreground, cursor, selection, then the 16 ANSI colours.
const THEMES = Object.fromEntries(Object.entries({
  'Classic':       '0c0c0c cccccc ffffff 264f78 0c0c0c c50f1f 13a10e c19c00 0037da 881798 3a96dd cccccc 767676 e74856 16c60c f9f1a5 3b78ff b4009e 61d6d6 f2f2f2',
  'Soft Night':    '1b1e2b c9cde0 c9cde0 3a4160 2a2e3f e06c85 8cc98f e5c07b 7aa2f7 b893e0 6fc3c9 c9cde0 565d7a f08ca0 a6dca9 f0d399 96b8ff cba9f0 8adbe0 e8eaf5',
  'Paper':         'faf8f2 33312e 33312e d6d0bf 33312e b3261e 3a7d2c 8a6100 1f5fae 8e3b8a 16707a 8f8b82 6b675f cf3b30 4a9a3a a87800 2f74cc a84ea3 1f8b96 33312e',
  'Dracula':       '282a36 f8f8f2 f8f8f2 44475a 21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff',
  'Nord':          '2e3440 d8dee9 d8dee9 434c5e 3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 4c566a bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4',
  'Catppuccin':    '1e1e2e cdd6f4 f5e0dc 45475a 45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 a6adc8',
  'One Dark':      '282c34 abb2bf 528bff 3e4451 282c34 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 abb2bf 5c6370 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 ffffff',
  'Monokai':       '272822 f8f8f2 f8f8f0 49483e 272822 f92672 a6e22e f4bf75 66d9ef ae81ff a1efe4 f8f8f2 75715e f92672 a6e22e f4bf75 66d9ef ae81ff a1efe4 f9f8f5',
  'High Contrast': '000000 ffffff ffff00 0050a0 000000 ff5f5f 5fff5f ffff5f 6fa8ff ff7fff 5fffff ffffff a0a0a0 ff8f8f 8fff8f ffff9f 9fc4ff ffafff 9fffff ffffff',
}).map(([name, colours]) => {
  const [background, foreground, cursor, selectionBackground, ...ansi] = colours.split(' ').map(c => '#' + c);
  const theme = { background, foreground, cursor, selectionBackground };
  ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].forEach((key, i) => {
    theme[key] = ansi[i];
    theme['bright' + key[0].toUpperCase() + key.slice(1)] = ansi[i + 8];
  });
  return [name, theme];
}));
const LIGHT_THEMES = ['Paper'];
