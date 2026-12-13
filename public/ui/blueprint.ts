// Draw the scan layers once per view, with the surrounding traces fading into its header.
export const PROJECT_BLUEPRINT = /* HTML */ `
  <svg
    class="project-blueprint"
    viewBox="0 0 480 208"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient id="glass" x1="0" x2="1" y1="0" y2="1">
        <stop stop-color="#83dbff"/>
        <stop offset=".46" stop-color="#398dff"/>
        <stop offset="1" stop-color="#2154c7"/>
      </linearGradient>
      <linearGradient id="rim">
        <stop stop-color="#58beff"/>
        <stop offset=".49" stop-color="#268aff"/>
        <stop offset=".51" stop-color="#164cba"/>
        <stop offset="1" stop-color="#478bfb"/>
      </linearGradient>
      <linearGradient id="circuit">
        <stop stop-color="currentColor" stop-opacity="0"/>
        <stop offset=".38" stop-color="currentColor" stop-opacity=".72"/>
        <stop offset=".85" stop-color="currentColor" stop-opacity=".72"/>
        <stop offset="1" stop-color="currentColor" stop-opacity="0"/>
      </linearGradient>
      <path
        id="plate"
        d="M-96-5-11-46Q0-51 11-46L96-5Q106 0 96 5L11 46Q0 51-11 46L-96 5Q-106 0-96-5Z"
      />
      <g id="layer">
        <use href="#plate" y="8" fill="url(#rim)" stroke="#65afff"/>
        <path d="M-101 0v8l14 7h174l14-7V0Z" fill="url(#rim)"/>
        <use href="#plate" fill="url(#glass)" stroke="#a5e5ff" stroke-width="1.4"/>
        <use href="#plate" transform="scale(.9)" stroke="#d4efff" stroke-opacity=".4"/>
        <path d="M-83 17l9 4m4 2 3 1.5" stroke="#c8f9ff" stroke-linecap="round"/>
      </g>
      <g id="port" stroke="currentColor">
        <circle r="7" fill="currentColor" fill-opacity=".1" stroke-opacity=".3"/>
        <circle r="3" fill="currentColor"/>
      </g>
    </defs>
    <g stroke="url(#circuit)" stroke-linejoin="round">
      <path d="M0 123h74l46-23h58l88-43 64 30h53l54-27h43"/>
      <path d="M20 80h58l45-22h47l69 34m98 2h65l33 16h45"/>
      <path d="M7 172h105l76-37h65m64-2h81l42 21h40"/>
      <path d="M90 208 220 144m70 10 110 54M82 0l162 80m80-26L435 0" stroke-dasharray="4 5"/>
      <path d="M88 38 395 188M145 193 455 41M81 154 389 3" opacity=".38"/>
    </g>
    <use href="#port" x="123" y="58"/>
    <use href="#port" x="120" y="100"/>
    <use href="#port" x="188" y="135"/>
    <use href="#port" x="383" y="87"/>
    <use href="#port" x="398" y="133"/>
    <g transform="translate(276 66)">
      <use href="#plate" y="89" stroke="currentColor" stroke-opacity=".55"
        stroke-dasharray="3 5"/>
      <use href="#layer" y="64" opacity=".44"/>
      <use href="#layer" y="32" opacity=".74"/>
      <path d="M-101 5v62M101 5v62M0 52v64" stroke="#90d9ff" stroke-dasharray="3 4"/>
      <g class="blueprint-cover">
        <use href="#layer"/>
        <path
          d="M-17-15-36 0l19 15m34-30L36 0 17 15M12-23-12 23"
          transform="matrix(1 -.31 .34 .72 0 0)"
          stroke="white"
          stroke-width="7"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </g>
    </g>
    <path d="M156 23v10m-5-5h10M348 171v10m-5-5h10M411 43v8m-4-4h8" stroke="currentColor"/>
  </svg>
`;
