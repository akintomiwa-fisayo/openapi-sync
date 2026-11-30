interface BrandMarkProps {
  className?: string;
  variant?: "badge" | "bare";
}

export default function BrandMark({
  className = "h-6 w-6",
  variant = "badge",
}: BrandMarkProps) {
  if (variant === "bare") {
    return (
      <svg
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        aria-hidden="true"
      >
        <path
          d="M7.5 14V7.5H18.5"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
        <path
          d="M24.5 18V24.5H13.5"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
        <rect x="13" y="13" width="6" height="6" fill="var(--accent)" />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="3" fill="#141413" />
      <rect
        x="0.5"
        y="0.5"
        width="31"
        height="31"
        rx="2.5"
        stroke="#2E2D29"
        strokeWidth="1"
      />
      <path
        d="M7.5 14V7.5H18.5"
        stroke="#F5F3EE"
        strokeWidth="3"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <path
        d="M24.5 18V24.5H13.5"
        stroke="#F5F3EE"
        strokeWidth="3"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <rect x="13" y="13" width="6" height="6" fill="#F04E32" />
    </svg>
  );
}
