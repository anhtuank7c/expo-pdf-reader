import { MorphSheetLayout } from 'expo-morph-menu';
import { Stack } from 'expo-router';

/** The screens of the menu: each expands from the card and collapses back into it. */
export default function SheetLayout() {
  return (
    <MorphSheetLayout>
      <Stack.Screen name="[key]" options={{ headerShown: false }} />
    </MorphSheetLayout>
  );
}
