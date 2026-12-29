package life.milan.app

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/* MILAN-DESIGN: one premium design system for the whole app. Type scale, corner system and tonal colors are derived from the user's chosen theme (MT), so all 15 themes keep working. */
object MilanType {
    val typography = Typography(
        displaySmall = TextStyle(fontWeight = FontWeight.Bold, fontSize = 32.sp, lineHeight = 38.sp, letterSpacing = (-0.5).sp),
        headlineMedium = TextStyle(fontWeight = FontWeight.Bold, fontSize = 26.sp, lineHeight = 32.sp, letterSpacing = (-0.3).sp),
        headlineSmall = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 22.sp, lineHeight = 28.sp, letterSpacing = (-0.2).sp),
        titleLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 26.sp, letterSpacing = (-0.1).sp),
        titleMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 22.sp, letterSpacing = 0.sp),
        titleSmall = TextStyle(fontWeight = FontWeight.Medium, fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.1.sp),
        bodyLarge = TextStyle(fontWeight = FontWeight.Normal, fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.1.sp),
        bodyMedium = TextStyle(fontWeight = FontWeight.Normal, fontSize = 14.sp, lineHeight = 21.sp, letterSpacing = 0.15.sp),
        bodySmall = TextStyle(fontWeight = FontWeight.Normal, fontSize = 12.sp, lineHeight = 17.sp, letterSpacing = 0.2.sp),
        labelLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.2.sp),
        labelMedium = TextStyle(fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp, letterSpacing = 0.3.sp),
        labelSmall = TextStyle(fontWeight = FontWeight.Medium, fontSize = 11.sp, lineHeight = 14.sp, letterSpacing = 0.4.sp)
    )
    val shapes = Shapes(
        extraSmall = RoundedCornerShape(6.dp), small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(16.dp),
        large = RoundedCornerShape(22.dp), extraLarge = RoundedCornerShape(28.dp)
    )
}

@Composable
fun MilanDesignTheme(content: @Composable () -> Unit) {
    val t = MT.cur
    val outline = lerp(t.card, t.fg, if (t.light) 0.18f else 0.16f)
    val outlineSoft = lerp(t.card, t.fg, 0.08f)
    val muted = lerp(t.fg, t.bg, 0.42f)
    val scheme = if (t.light) lightColorScheme(
        primary = Purple, onPrimary = Color.White, primaryContainer = lerp(t.bg, t.accent, 0.14f), onPrimaryContainer = t.fg,
        secondary = Purple, background = Bg, onBackground = t.fg, surface = Bg, onSurface = t.fg,
        surfaceVariant = Card, onSurfaceVariant = muted, outline = outline, outlineVariant = outlineSoft
    ) else darkColorScheme(
        primary = Purple, onPrimary = Color.White, primaryContainer = lerp(t.bg, t.accent, 0.22f), onPrimaryContainer = t.fg,
        secondary = Purple, background = Bg, onBackground = t.fg, surface = Bg, onSurface = t.fg,
        surfaceVariant = Card, onSurfaceVariant = muted, outline = outline, outlineVariant = outlineSoft
    )
    MaterialTheme(colorScheme = scheme, typography = MilanType.typography, shapes = MilanType.shapes, content = content)
}
