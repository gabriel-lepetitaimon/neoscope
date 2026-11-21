import streamlit as st

from neoscope import HelloButton, render_streamlit

st.set_page_config(page_title="Test Neoscope Streamlit", layout="centered")
st.title("Test de synchronisation & persistance : HelloButton")

# Journal des événements dans session_state pour vérifier qu'il n'y a aucune duplication
if "event_log" not in st.session_state:
    st.session_state.event_log = []

tab_main, tab_remount = st.tabs(["1. Test principal", "2. Onglet vide (test démontage DOM)"])

with tab_main:
    st.subheader("Widget principal (valeur initiale = 10)")

    # 1. Rendu avec état persistant : `value=10` ne s'applique qu'au premier montage
    btn = render_streamlit(HelloButton(value=10), key="primary_hello_btn")

    # 2. Enregistrement d'un callback d'événement Python (ré-enregistré à chaque rerun)
    def handle_click(clicked_value: int) -> None:
        st.session_state.event_log.append(f"on_click reçu avec value={clicked_value}")
        # Test de mutation de l'état persistant directement depuis le callback d'événement :
        if st.session_state.get("auto_bonus_on_click", False):
            btn.value += 100

    btn.on_click(handle_click)

    st.divider()

    # 3. Affichage de l'état Python courant (doit rester synchronisé avec le frontend)
    col_metric, col_controls = st.columns([1, 2])
    with col_metric:
        st.metric("Valeur Python (`btn.value`)", btn.value)
        st.checkbox("Bonus +100 dans `on_click`", key="auto_bonus_on_click")

    with col_controls:
        st.write("**Actions Python -> Frontend :**")
        c1, c2, c3 = st.columns(3)

        if c1.button("Set `value = 42`", use_container_width=True):
            btn.value = 42
            st.rerun()

        if c2.button("Reset `value = 0`", use_container_width=True):
            btn.value = 0
            st.rerun()

        if c3.button("Cmd `increment(5)`", use_container_width=True):
            btn.increment(5)
            st.rerun()

    st.divider()

    # 4. Vérification de non-duplication des callbacks
    st.subheader("Journal des appels `on_click` (vérification anti-duplication)")
    if st.button("Vider le journal"):
        st.session_state.event_log.clear()
        st.rerun()

    if st.session_state.event_log:
        for entry in reversed(st.session_state.event_log[-10:]):
            st.text(f"• {entry}")
    else:
        st.caption("Aucun événement `click` reçu pour l'instant.")

with tab_remount:
    st.info(
        "Le widget de l'onglet 1 est démonté du DOM tant que cet onglet est actif. "
        "Revenez sur l'onglet 1 pour vérifier que `syncFull` restaure exactement `btn.value`."
    )
