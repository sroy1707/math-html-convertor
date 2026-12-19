r"""
Unit tests for LatexValidator module:
- Balanced braces detection and auto-repair
- \left and \right delimiter pairing
- \frac normalization
- Physics notation (vectors, differentials, bra-ket, units)
- Chemistry reaction formatting with mhchem \ce{}
- Multi-line aligned environment wrapping
- Syntax validation and warning generation
"""


import unittest
from ocr_engine.latex_validator import LatexValidator


class TestLatexValidator(unittest.TestCase):
    def test_balanced_braces_detection(self):
        balanced, opens, closes = LatexValidator.check_balanced_braces(r"\frac{a}{b}")
        self.assertTrue(balanced)
        self.assertEqual(opens, 2)
        self.assertEqual(closes, 2)

        unbalanced, opens, closes = LatexValidator.check_balanced_braces(r"\frac{a}{b")
        self.assertFalse(unbalanced)
        self.assertEqual(opens, 2)
        self.assertEqual(closes, 1)

    def test_repair_balanced_braces(self):
        # Missing closing brace
        repaired = LatexValidator.repair_balanced_braces(r"\frac{a}{b")
        self.assertEqual(repaired, r"\frac{a}{b}")

        # Extra closing brace at end
        repaired2 = LatexValidator.repair_balanced_braces(r"\frac{a}{b}}")
        self.assertEqual(repaired2, r"\frac{a}{b}")

    def test_balance_left_right(self):
        # Missing \right
        repaired = LatexValidator.balance_left_right(r"\left( x + y")
        self.assertEqual(repaired, r"\left( x + y\right.")

        # Already balanced
        balanced = LatexValidator.balance_left_right(r"\left( x + y \right)")
        self.assertEqual(balanced, r"\left( x + y \right)")

    def test_fraction_normalization(self):
        # Shorthand \frac 1 2 -> \frac{1}{2}
        norm1 = LatexValidator.normalize_fractions(r"\frac 1 2")
        self.assertEqual(norm1, r"\frac{1}{2}")

        norm2 = LatexValidator.normalize_fractions(r"\frac 1{2}")
        self.assertEqual(norm2, r"\frac{1}{2}")

        norm3 = LatexValidator.normalize_fractions(r"\frac{a} b")
        self.assertEqual(norm3, r"\frac{a}{b}")

    def test_physics_notation_vectors_and_units(self):
        # Vector arrow
        phys1 = LatexValidator.normalize_physics_notation(r"\vec v + \hat i")
        self.assertIn(r"\vec{v}", phys1)
        self.assertIn(r"\hat{i}", phys1)

        # Bra-ket
        phys2 = LatexValidator.normalize_physics_notation(r"< \psi | \phi >")
        self.assertIn(r"\langle \psi |", phys2)
        self.assertIn(r"| \phi \rangle", phys2)

        # Derivatives
        phys3 = LatexValidator.normalize_physics_notation(r"\partial / \partial x")
        self.assertIn(r"\frac{\partial}{\partial x}", phys3)

        # Units
        phys4 = LatexValidator.normalize_physics_notation(r"v = 15 m/s")
        self.assertIn(r"15\,\text{m/s}", phys4)

    def test_chemistry_reaction_detection_and_mhchem(self):
        self.assertTrue(LatexValidator.is_chemistry_reaction("2H2 + O2 -> 2H2O"))
        self.assertTrue(LatexValidator.is_chemistry_reaction(r"CH4 + 2O2 \rightarrow CO2 + 2H2O"))
        self.assertTrue(LatexValidator.is_chemistry_reaction("N2 + 3H2 <=> 2NH3"))
        self.assertFalse(LatexValidator.is_chemistry_reaction("x + y = z"))
        self.assertFalse(LatexValidator.is_chemistry_reaction("Hello world"))

        # Conversion to \ce{...}
        mh1 = LatexValidator.convert_to_mhchem("2H2 + O2 -> 2H2O")
        self.assertEqual(mh1, r"\ce{2H2 + O2 -> 2H2O}")

        mh2 = LatexValidator.convert_to_mhchem(r"CH4 + 2O2 \rightarrow CO2 + 2H2O")
        self.assertEqual(mh2, r"\ce{CH4 + 2O2 -> CO2 + 2H2O}")

    def test_multiline_aligned_wrapping(self):
        multiline = "x = 1 \\\\\n y = 2"
        wrapped = LatexValidator.wrap_multiline_aligned(multiline)
        self.assertTrue(wrapped.startswith(r"\begin{aligned}"))
        self.assertTrue(wrapped.endswith(r"\end{aligned}"))

    def test_full_validate_latex(self):
        # Unbalanced braces auto-repair and warning
        res = LatexValidator.validate_latex(r"\int_0^\infty e^{-x} dx = 1")
        self.assertTrue(res["valid"])
        self.assertEqual(len(res["warnings"]), 0)

        unclosed_res = LatexValidator.validate_latex(r"\frac{1}{2")
        self.assertEqual(unclosed_res["repaired_latex"], r"\frac{1}{2}")
        self.assertTrue(any("Unbalanced curly braces" in w for w in unclosed_res["warnings"]))


if __name__ == "__main__":
    unittest.main()
