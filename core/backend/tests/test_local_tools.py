import pytest
from chemez.local_tools import answer,balance,convert,formula_info


def test_balancing_conserves_atoms():
    assert balance('Fe + O2 -> Fe2O3')=='4 Fe + 3 O2 → 2 Fe2O3'
    assert balance('C2H6 + O2 -> CO2 + H2O')=='2 C2H6 + 7 O2 → 4 CO2 + 6 H2O'
    assert balance('Ca(OH)2 + HCl -> CaCl2 + H2O')=='Ca(OH)2 + 2 HCl → CaCl2 + 2 H2O'


def test_invalid_or_ambiguous_balance_is_not_guessed():
    for value in ('H2 -> CO2','C + O2 -> CO + CO2','H2 + O2 -> H2 + O2'):
        with pytest.raises(ValueError):balance(value)


def test_unit_conversion_and_incompatible_dimensions():
    assert convert(250,'mg','g')==pytest.approx(.25)
    assert convert(25,'degC','kelvin')==pytest.approx(298.15)
    with pytest.raises(Exception):convert(3,'meter','second')
    with pytest.raises(ValueError):convert(3,'m**999','m')


def test_formula_and_bounds():
    assert formula_info('Ca(OH)2')['composition']=={'Ca':1,'H':2,'O':2}
    assert formula_info('H2O')['mass']==pytest.approx(18.015,abs=.002)
    with pytest.raises(ValueError):formula_info('C999999999')


def test_only_explicit_calculations_are_intercepted():
    assert answer('hello') is None
    assert answer('Explain why ethanol is polar') is None
    assert '0.25 g' in answer('convert 250 mg to g')
    assert '4 Fe' in answer('balance Fe + O2 -> Fe2O3')
    assert 'g/mol' in answer('molar mass of NaOH')


def test_offline_element_reference():
    result=answer('atomic properties of oxygen')
    assert 'Oxygen (O)' in result and '| Atomic number | 8 |' in result


def test_calculated_chlorine_isotope_envelope():
    from chemez.local_tools import isotope_table
    table=isotope_table('Cl2')
    assert '100.00' in table and '63.99' in table and '10.24' in table
    assert 'fragmentation' in table and 'z = +1' in table
    assert isotope_table('C201H404') is None


def test_a_worded_problem_is_left_to_the_model():
    from chemez.local_tools import answer
    # ".+?" between the number and "in" once swallowed a whole van der Waals question, so the
    # learner got "this local calculation could not be completed" instead of an answer.
    for question in ['2.00 mol of a van der Waals gas (a = 1.36 L2 bar mol-2, b = 0.0319 L/mol) is in 5.00 L at 300 K. Find the pressure in bar',
                     '0.50 mol of an ideal gas is held in a 2.0 L flask at 300 K. Give the pressure in atm',
                     'A 25.0 mL sample of HCl is titrated to the endpoint in 18.2 mL']:
        assert answer(question) is None


def test_results_are_written_the_way_a_chemist_writes_them():
    from chemez.local_tools import answer, significant
    assert significant(253.3125) == '253.3' and significant(0.25) == '0.25' and significant(1000.0) == '1000'
    assert '253.3 kPa' in answer('Convert 2.5 atm to kPa')
    assert '98.08 g/mol' in answer('molar mass of H2SO4')


def test_fast_unit_table_matches_pint_and_falls_back_for_exotic_units():
    from chemez.local_tools import _units, convert
    cases = [
        (250, 'mg', 'g'), (2.5, 'atm', 'kPa'), (760, 'torr', 'atm'),
        (25, 'degC', 'kelvin'), (300, 'K', 'degC'), (68, 'degF', 'degC'),
        (1.5, 'L', 'mL'), (500, 'uL', 'mL'), (2, 'kcal', 'kJ'),
        (100, 'mM', 'M'), (50, 'nm', 'angstrom'), (1.5, 'hr', 's'),
    ]
    u = _units()
    for val, src, dst in cases:
        expected = float(u.Quantity(val, src).to(dst).magnitude)
        assert convert(val, src, dst) == pytest.approx(expected, rel=1e-9), (val, src, dst)
    # Exotic compound units still work via lazy pint fallback.
    assert convert(8.314, 'J / mol / K', 'cal / mol / K') == pytest.approx(1.98709369, rel=1e-5)
    assert convert(1.0, 'g / cm**3', 'kg / m**3') == pytest.approx(1000.0, rel=1e-9)
