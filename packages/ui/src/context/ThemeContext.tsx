import React, { createContext, useContext, useEffect, useState } from 'react';

type Theme = 'light' | 'dark' | 'system';

interface ThemeContextType {
    theme: Theme;
    setTheme: (theme: Theme) => void;
    accentColor: string;
    setAccentColor: (color: string) => void; // Hex color
    borderRadius: number;
    setBorderRadius: (radius: number) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

interface ThemeProviderProps {
    children: React.ReactNode;
    defaultTheme?: Theme;
    defaultAccent?: string;
    defaultBorderRadius?: number;
    storageKey?: string;
}

export function ThemeProvider({
    children,
    defaultTheme = 'system',
    defaultAccent = '#2563eb',
    defaultBorderRadius = 8,
    storageKey = 'dms-theme'
}: ThemeProviderProps) {
    const [theme, setTheme] = useState<Theme>(
        () => (localStorage.getItem(storageKey) as Theme) || defaultTheme
    );

    const [accentColor, setAccentColor] = useState<string>(
        () => localStorage.getItem(`${storageKey}-accent`) || defaultAccent
    );

    const [borderRadius, setBorderRadius] = useState<number>(() => {
        const storedValue = localStorage.getItem(`${storageKey}-radius`);
        if (storedValue === null) return defaultBorderRadius;
        const stored = Number(storedValue);
        return Number.isFinite(stored) ? Math.min(24, Math.max(0, stored)) : defaultBorderRadius;
    });

    useEffect(() => {
        const root = window.document.documentElement;

        // Remove existing
        root.classList.remove('light', 'dark');

        // Handle System
        if (theme === 'system') {
            const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches
                ? 'dark'
                : 'light';
            root.classList.add(systemTheme);
            root.setAttribute('data-theme', systemTheme);
        } else {
            root.classList.add(theme);
            root.setAttribute('data-theme', theme);
        }

        // Persist
        localStorage.setItem(storageKey, theme);
    }, [theme, storageKey]);

    useEffect(() => {
        // Apply Accent Color Override
        if (accentColor) {
            document.documentElement.style.setProperty('--brand-primary', accentColor);
            document.documentElement.style.setProperty('--color-primary', accentColor);
            document.documentElement.style.setProperty('--border-brand', accentColor);
            document.documentElement.style.setProperty('--border-focus', accentColor);
            document.documentElement.style.setProperty('--color-primary-hover', accentColor);
            // We might want to calculate hover shade darker logic here if needed, 
            // e.g., using tinycolor2 or manual HSL manipulation. 
            // For now, let's just set the primary.
            localStorage.setItem(`${storageKey}-accent`, accentColor);
        }
    }, [accentColor, storageKey]);

    useEffect(() => {
        const radius = Math.min(24, Math.max(0, borderRadius));
        const root = document.documentElement;
        root.style.setProperty('--radius-sm', `${Math.max(0, radius - 4)}px`);
        root.style.setProperty('--radius-md', `${radius}px`);
        root.style.setProperty('--radius-lg', `${radius + 4}px`);
        root.style.setProperty('--radius-xl', `${radius + 8}px`);
        localStorage.setItem(`${storageKey}-radius`, String(radius));
    }, [borderRadius, storageKey]);

    const value = {
        theme,
        setTheme,
        accentColor,
        setAccentColor,
        borderRadius,
        setBorderRadius,
    };

    return (
        <ThemeContext.Provider value={value}>
            {children}
        </ThemeContext.Provider>
    );
}

export function useTheme() {
    const context = useContext(ThemeContext);

    if (context === undefined)
        throw new Error('useTheme must be used within a ThemeProvider');

    return context;
}
