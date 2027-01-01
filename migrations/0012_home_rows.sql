-- Accounts that never changed the original rows get the new ones; chosen orders stay.
UPDATE user_preferences
SET values_json=json_set(values_json,'$.home_sections',json('["continue","mylist","topten","recommended","recent","collections"]'))
WHERE json_extract(values_json,'$.home_sections')='["continue","collections","recommended","top"]';
